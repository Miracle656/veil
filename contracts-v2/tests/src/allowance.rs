//! Allowances: a rule for one token, signed by one limited key, capped per
//! rolling period by OpenZeppelin's spending-limit policy. The wallet's own
//! two keys keep full control and can take the allowance away.
//! See docs/adr/0008-allowances.md.
extern crate std;

use ed25519_dalek::{Signer as _, SigningKey};
use sha2::{Digest, Sha256};
use soroban_sdk::{
    contracttype,
    testutils::{Address as _, Ledger as _},
    token::{StellarAssetClient, TokenClient},
    xdr::{
        self, HashIdPreimage, HashIdPreimageSorobanAuthorization, InvokeContractArgs, Limits,
        ReadXdr, ScVal, SorobanAddressCredentials, SorobanAuthorizationEntry,
        SorobanAuthorizedFunction, SorobanAuthorizedInvocation, SorobanCredentials, WriteXdr,
    },
    Address, Bytes, BytesN, Env, IntoVal, Map, MuxedAddress, String, TryFromVal, Val, Vec,
};
use std::vec::Vec as StdVec;

use crate::harness::{
    account, ed25519_verifier, factory, mldsa_verifier, spending_limit_policy, webauthn_verifier,
    AuthDigestPreimage, AuthPayload, Passkey, QuantumKey, Signer, Who, World,
};

/// Mirrors `stellar_accounts::policies::spending_limit::SpendingLimitAccountParams`.
#[contracttype]
#[derive(Clone)]
pub struct SpendingLimitAccountParams {
    pub period_ledgers: u32,
    pub spending_limit: i128,
}

/// A wallet on a ledger that is not near zero. The policy's window is "the last
/// `period_ledgers` ledgers"; in a brand-new test host the ledger number is 0,
/// which is inside no real network's range and makes every entry look expired.
pub(crate) fn world() -> World {
    let e = Env::default();
    e.ledger().with_mut(|l| l.sequence_number = 500_000);
    let webauthn = e.register(webauthn_verifier::WASM, ());
    let mldsa = e.register(mldsa_verifier::WASM, ());
    let account_hash = e.deployer().upload_contract_wasm(account::WASM);
    let factory_addr = e.register(factory::WASM, (account_hash,));
    World::assemble(
        e,
        webauthn,
        mldsa,
        factory_addr,
        Passkey::new(7),
        QuantumKey::new(9),
    )
}

pub(crate) const LIMIT: i128 = 100;
pub(crate) const PERIOD: u32 = 1_000;

pub(crate) struct Allowance<'a> {
    pub(crate) w: &'a World,
    pub(crate) ed25519_verifier: Address,
    pub(crate) policy: Address,
    pub(crate) key: SigningKey,
    pub(crate) rule_id: u32,
}

impl<'a> Allowance<'a> {
    /// The owner, with both keys, gives `key` an allowance on the test token.
    /// An allowance not granted yet: its key, the key's verifier and the
    /// spending-limit policy, registered in `w`.
    pub(crate) fn unsigned(w: &'a World) -> Self {
        Self {
            w,
            ed25519_verifier: w.e.register(ed25519_verifier::WASM, ()),
            policy: w.e.register(spending_limit_policy::WASM, ()),
            key: SigningKey::from_bytes(&[33; 32]),
            rule_id: 0,
        }
    }

    fn grant(w: &'a World, valid_until: Option<u32>) -> Self {
        let mut a = Self::unsigned(w);
        let args = a.grant_args(valid_until);
        w.e.set_auths(&[w.entry(&w.account, "add_context_rule", args.clone(), Who::Both, 900)]);
        let rule: account::ContextRule = w.e.invoke_contract(
            &w.account,
            &soroban_sdk::Symbol::new(&w.e, "add_context_rule"),
            args,
        );
        a.rule_id = rule.id;
        w.e.set_auths(&[]);
        a
    }

    pub(crate) fn signer(&self) -> Signer {
        Signer::External(
            self.ed25519_verifier.clone(),
            Bytes::from_slice(&self.w.e, self.key.verifying_key().as_bytes()),
        )
    }

    fn grant_args(&self, valid_until: Option<u32>) -> Vec<Val> {
        let e = &self.w.e;
        let mut policies: Map<Address, Val> = Map::new(e);
        policies.set(
            self.policy.clone(),
            SpendingLimitAccountParams {
                period_ledgers: PERIOD,
                spending_limit: LIMIT,
            }
            .into_val(e),
        );
        (
            account::ContextRuleType::CallContract(self.w.token.clone()),
            String::from_str(e, "allowance"),
            valid_until,
            Vec::from_array(e, [self.signer()]),
            policies,
        )
            .into_val(e)
    }

    /// An entry for `contract.fn_name(args)` signed by the allowance key alone,
    /// under the allowance rule.
    pub(crate) fn entry(
        &self,
        contract: &Address,
        fn_name: &str,
        args: Vec<Val>,
        nonce: i64,
    ) -> SorobanAuthorizationEntry {
        let e = &self.w.e;
        let sc_args: StdVec<ScVal> = args
            .iter()
            .map(|v| ScVal::try_from_val(e, &v).unwrap())
            .collect();
        let invocation = SorobanAuthorizedInvocation {
            function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
                contract_address: contract.try_into().unwrap(),
                function_name: fn_name.try_into().unwrap(),
                args: sc_args.try_into().unwrap(),
            }),
            sub_invocations: xdr::VecM::default(),
        };
        let expiration = e.ledger().sequence() + 100;
        let preimage = HashIdPreimage::SorobanAuthorization(HashIdPreimageSorobanAuthorization {
            network_id: xdr::Hash(e.ledger().network_id().to_array()),
            nonce,
            signature_expiration_ledger: expiration,
            invocation: invocation.clone(),
        });
        let hash: [u8; 32] = Sha256::digest(preimage.to_xdr(Limits::none()).unwrap()).into();
        let rule_ids = Vec::from_array(e, [self.rule_id]);
        let digest = self.w.account_client().auth_digest(&AuthDigestPreimage {
            account: self.w.account.clone(),
            signature_payload: BytesN::from_array(e, &hash),
            context_rule_ids: rule_ids.clone(),
        });
        let mut signers = Map::new(e);
        signers.set(
            self.signer(),
            Bytes::from_slice(e, &self.key.sign(&digest.to_array()).to_bytes()),
        );
        let credential: Val = AuthPayload {
            signers,
            context_rule_ids: rule_ids,
        }
        .into_val(e);
        SorobanAuthorizationEntry {
            credentials: SorobanCredentials::Address(SorobanAddressCredentials {
                address: (&self.w.account).try_into().unwrap(),
                nonce,
                signature_expiration_ledger: expiration,
                signature: ScVal::try_from_val(e, &credential).unwrap(),
            }),
            root_invocation: invocation,
        }
    }

    /// Try to send `amount` of `token` to `to` with the allowance key.
    pub(crate) fn spend_to(
        &self,
        token: &Address,
        to: &MuxedAddress,
        amount: i128,
        nonce: i64,
    ) -> bool {
        let e = &self.w.e;
        let args: Vec<Val> = (self.w.account.clone(), to.clone(), amount).into_val(e);
        e.set_auths(&[self.entry(token, "transfer", args, nonce)]);
        let ok = TokenClient::new(e, token)
            .try_transfer(&self.w.account, to, &amount)
            .is_ok();
        e.set_auths(&[]);
        ok
    }

    /// Try to send `amount` of `token` with the allowance key.
    fn spend(&self, token: &Address, amount: i128, nonce: i64) -> bool {
        let e = &self.w.e;
        let to = Address::generate(e);
        let args: Vec<Val> = (self.w.account.clone(), to.clone(), amount).into_val(e);
        e.set_auths(&[self.entry(token, "transfer", args, nonce)]);
        let ok = TokenClient::new(e, token)
            .try_transfer(&self.w.account, &to, &amount)
            .is_ok();
        e.set_auths(&[]);
        ok
    }
}

#[test]
fn the_allowance_key_spends_up_to_the_limit_and_no_further() {
    let w = world();
    let a = Allowance::grant(&w, None);
    assert_eq!(a.rule_id, 1);

    assert!(a.spend(&w.token, 60, 1));
    assert!(
        !a.spend(&w.token, 41, 2),
        "60 + 41 is over the limit of 100"
    );
    assert!(a.spend(&w.token, 40, 3), "60 + 40 is exactly the limit");
    assert!(!a.spend(&w.token, 1, 4));
    assert_eq!(w.token_client().balance(&w.account), 900);
}

#[test]
fn the_limit_is_a_rolling_window() {
    let w = world();
    let a = Allowance::grant(&w, None);
    assert!(a.spend(&w.token, 100, 1));
    assert!(!a.spend(&w.token, 1, 2));

    w.e.ledger().with_mut(|l| l.sequence_number += PERIOD - 1);
    assert!(
        !a.spend(&w.token, 1, 3),
        "one ledger before the window clears"
    );
    w.e.ledger().with_mut(|l| l.sequence_number += 1);
    assert!(a.spend(&w.token, 100, 4));
}

#[test]
fn the_allowance_is_for_one_token_and_for_transfers_only() {
    let w = world();
    let a = Allowance::grant(&w, None);

    // Another token the wallet also holds.
    let other =
        w.e.register_stellar_asset_contract_v2(Address::generate(&w.e))
            .address();
    w.e.mock_all_auths();
    StellarAssetClient::new(&w.e, &other).mint(&w.account, &1_000);
    w.e.set_auths(&[]);
    assert!(!a.spend(&other, 1, 1), "the rule names one token");

    // `approve` would let a spender take any amount later: not a transfer, refused.
    let spender = Address::generate(&w.e);
    let args: Vec<Val> = (w.account.clone(), spender.clone(), 1_000_i128, 10_000u32).into_val(&w.e);
    w.e.set_auths(&[a.entry(&w.token, "approve", args, 2)]);
    assert!(w
        .token_client()
        .try_approve(&w.account, &spender, &1_000, &10_000)
        .is_err());

    // A negative amount is refused, not treated as free.
    assert!(!a.spend(&w.token, -5, 3));
}

#[test]
fn the_allowance_key_cannot_touch_the_wallet_itself() {
    let w = world();
    let a = Allowance::grant(&w, None);

    let new_hash = w.e.deployer().upload_contract_wasm(account::WASM);
    let args: Vec<Val> = (new_hash.clone(), w.account.clone()).into_val(&w.e);
    w.e.set_auths(&[a.entry(&w.account, "upgrade", args, 1)]);
    assert!(w
        .account_client()
        .try_upgrade(&new_hash, &w.account)
        .is_err());

    let extra = Signer::Delegated(Address::generate(&w.e));
    let args: Vec<Val> = (0u32, extra.clone()).into_val(&w.e);
    w.e.set_auths(&[a.entry(&w.account, "add_signer", args, 2)]);
    assert!(w.account_client().try_add_signer(&0, &extra).is_err());

    // It cannot raise its own limit either.
    let rule = w.account_client().get_context_rule(&a.rule_id);
    let policy = spending_limit_policy::Client::new(&w.e, &a.policy);
    w.e.set_auths(&[]);
    let rule_val: Val = rule.into_val(&w.e);
    let rule: spending_limit_policy::ContextRule = soroban_sdk::FromVal::from_val(&w.e, &rule_val);
    assert!(policy
        .try_set_spending_limit(&1_000_000, &rule, &w.account)
        .is_err());
    assert_eq!(
        policy
            .get_spending_limit_data(&a.rule_id, &w.account)
            .spending_limit,
        LIMIT
    );
}

#[test]
fn the_owner_is_not_limited_and_can_take_the_allowance_away() {
    let w = world();
    let a = Allowance::grant(&w, None);

    // Both of the owner's keys, under the wallet's own rule: no limit applies.
    let to = Address::generate(&w.e);
    let args: Vec<Val> = (w.account.clone(), to.clone(), 500_i128).into_val(&w.e);
    w.e.set_auths(&[w.entry(&w.token, "transfer", args, Who::Both, 1)]);
    w.token_client().transfer(&w.account, &to, &500);
    assert_eq!(w.token_client().balance(&to), 500);

    // One owner key cannot remove the rule; both can.
    let args: Vec<Val> = (a.rule_id,).into_val(&w.e);
    w.e.set_auths(&[w.entry(
        &w.account,
        "remove_context_rule",
        args.clone(),
        Who::PasskeyOnly,
        2,
    )]);
    assert!(w
        .account_client()
        .try_remove_context_rule(&a.rule_id)
        .is_err());
    w.e.set_auths(&[w.entry(&w.account, "remove_context_rule", args, Who::Both, 3)]);
    w.account_client().remove_context_rule(&a.rule_id);

    assert!(
        !a.spend(&w.token, 1, 4),
        "a removed allowance spends nothing"
    );
}

#[test]
fn an_allowance_can_expire_on_its_own() {
    let w = world();
    let until = w.e.ledger().sequence() + 50;
    let a = Allowance::grant(&w, Some(until));
    assert!(a.spend(&w.token, 10, 1));
    w.e.ledger().with_mut(|l| l.sequence_number = until + 1);
    assert!(!a.spend(&w.token, 10, 2));
}

#[test]
fn granting_an_allowance_needs_both_owner_keys() {
    let w = world();
    let probe = Allowance {
        w: &w,
        ed25519_verifier: w.e.register(ed25519_verifier::WASM, ()),
        policy: w.e.register(spending_limit_policy::WASM, ()),
        key: SigningKey::from_bytes(&[33; 32]),
        rule_id: 0,
    };
    let args = probe.grant_args(None);
    for (who, nonce) in [(Who::PasskeyOnly, 1), (Who::QuantumOnly, 2)] {
        w.e.set_auths(&[w.entry(&w.account, "add_context_rule", args.clone(), who, nonce)]);
        assert!(w
            .e
            .try_invoke_contract::<account::ContextRule, soroban_sdk::Error>(
                &w.account,
                &soroban_sdk::Symbol::new(&w.e, "add_context_rule"),
                args.clone()
            )
            .is_err());
    }
    assert_eq!(w.account_client().get_context_rules_count(), 1);
}

// ---- Against the SDK: fixtures/interop.json, section "allowance" ----

#[test]
fn the_account_accepts_the_sdks_allowance_grant_and_credential() {
    let f: serde_json::Value =
        serde_json::from_str(include_str!("../fixtures/interop.json")).unwrap();
    let a = &f["allowance"];
    let bytes = |v: &serde_json::Value, k: &str| hex::decode(v[k].as_str().unwrap()).unwrap();
    let addr = |e: &Env, v: &serde_json::Value, k: &str| {
        Address::from_string(&String::from_str(e, v[k].as_str().unwrap()))
    };

    let e = Env::default();
    e.ledger()
        .with_mut(|l| l.network_id = bytes(&f, "networkId").try_into().unwrap());
    let (webauthn, mldsa, factory_addr) = (
        addr(&e, &f, "webauthnVerifier"),
        addr(&e, &f, "mldsaVerifier"),
        addr(&e, &f, "factory"),
    );
    e.register_at(&webauthn, webauthn_verifier::WASM, ());
    e.register_at(&mldsa, mldsa_verifier::WASM, ());
    e.register_at(&addr(&e, a, "ed25519Verifier"), ed25519_verifier::WASM, ());
    e.register_at(&addr(&e, a, "policy"), spending_limit_policy::WASM, ());
    let account_hash = e.deployer().upload_contract_wasm(account::WASM);
    e.register_at(&factory_addr, factory::WASM, (account_hash,));
    let w = World::assemble(
        e,
        webauthn,
        mldsa,
        factory_addr,
        Passkey::new(7),
        QuantumKey::new(9),
    );
    assert_eq!(w.account, addr(&w.e, &f, "account"));

    // The grant, with the arguments exactly as the SDK encoded them.
    let args: StdVec<ScVal> = a["grantArgsXdr"]
        .as_array()
        .unwrap()
        .iter()
        .map(|x| ScVal::from_xdr_base64(x.as_str().unwrap(), Limits::none()).unwrap())
        .collect();
    let mut vals: Vec<Val> = Vec::new(&w.e);
    for v in &args {
        vals.push_back(Val::try_from_val(&w.e, v).unwrap());
    }
    w.e.set_auths(&[w.entry(&w.account, "add_context_rule", vals.clone(), Who::Both, 1)]);
    let rule: account::ContextRule = w.e.invoke_contract(
        &w.account,
        &soroban_sdk::Symbol::new(&w.e, "add_context_rule"),
        vals,
    );
    w.e.set_auths(&[]);
    assert_eq!(rule.id, a["ruleId"].as_u64().unwrap() as u32);
    assert_eq!(rule.signers.len(), 1);
    assert_eq!(rule.policies.len(), 1);

    // The SDK's allowance credential authorizes a transfer of the named token.
    let token = addr(&w.e, a, "token");
    let payload = BytesN::from_array(&w.e, &bytes(&f, "signaturePayload").try_into().unwrap());
    let credential =
        ScVal::from_xdr_base64(a["credentialXdr"].as_str().unwrap(), Limits::none()).unwrap();
    let credential = Val::try_from_val(&w.e, &credential).unwrap();
    let context = |contract: &Address, amount: i128| {
        use soroban_sdk::auth::{Context, ContractContext};
        Vec::from_array(
            &w.e,
            [Context::Contract(ContractContext {
                contract: contract.clone(),
                fn_name: soroban_sdk::Symbol::new(&w.e, "transfer"),
                args: (w.account.clone(), Address::generate(&w.e), amount).into_val(&w.e),
            })],
        )
    };
    let limit = a["limit"].as_str().unwrap().parse::<i128>().unwrap();
    let check = |contract: &Address, amount: i128| {
        w.e.try_invoke_contract_check_auth::<soroban_sdk::Error>(
            &w.account,
            &payload,
            credential,
            &context(contract, amount),
        )
        .is_ok()
    };
    assert!(!check(&token, limit + 1), "over the limit");
    assert!(!check(&w.token, 1), "another token");
    assert!(check(&token, limit));
}
