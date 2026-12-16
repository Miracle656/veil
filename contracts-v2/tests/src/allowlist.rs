//! A recipient allowlist on an allowance: the limited key may pay only the
//! recipients the owner approved, and still only within the spending limit.
//! Only the owner's two keys can change the list.
//! See docs/adr/0009-recipient-allowlist.md.
extern crate std;

use soroban_sdk::{
    testutils::{Address as _, MuxedAddress as _},
    token::TokenClient,
    Address, IntoVal, Map, MuxedAddress, String, Symbol, Val, Vec,
};
use std::vec::Vec as StdVec;

use crate::allowance::{world, Allowance, SpendingLimitAccountParams, LIMIT, PERIOD};
use crate::harness::{account, recipient_allowlist_policy, Who, World};

type Params = recipient_allowlist_policy::RecipientAllowlistParams;

fn list_params(w: &World, recipients: &[Address]) -> Val {
    Params {
        recipients: Vec::from_slice(&w.e, recipients),
    }
    .into_val(&w.e)
}

/// The arguments of `add_context_rule` for a rule signed by the allowance key.
fn rule_args(
    w: &World,
    a: &Allowance,
    context_type: account::ContextRuleType,
    policies: Map<Address, Val>,
) -> Vec<Val> {
    (
        context_type,
        String::from_str(&w.e, "allowance"),
        None::<u32>,
        Vec::from_array(&w.e, [a.signer()]),
        policies,
    )
        .into_val(&w.e)
}

/// Adds a rule with both of the owner's keys. `None` when the account refuses.
fn add_rule(w: &World, args: Vec<Val>, nonce: i64) -> Option<u32> {
    w.e.set_auths(&[w.entry(
        &w.account,
        "add_context_rule",
        args.clone(),
        Who::Both,
        nonce,
    )]);
    let result =
        w.e.try_invoke_contract::<account::ContextRule, soroban_sdk::Error>(
            &w.account,
            &Symbol::new(&w.e, "add_context_rule"),
            args,
        );
    w.e.set_auths(&[]);
    match result {
        Ok(Ok(rule)) => Some(rule.id),
        _ => None,
    }
}

/// An allowance on the test token with both policies: the spending limit and
/// the recipient list.
struct Listed<'a> {
    a: Allowance<'a>,
    list: Address,
}

impl<'a> Listed<'a> {
    fn grant(w: &'a World, recipients: &[Address]) -> Self {
        let mut a = Allowance::unsigned(w);
        let list = w.e.register(recipient_allowlist_policy::WASM, ());
        let mut policies: Map<Address, Val> = Map::new(&w.e);
        policies.set(
            a.policy.clone(),
            SpendingLimitAccountParams {
                period_ledgers: PERIOD,
                spending_limit: LIMIT,
            }
            .into_val(&w.e),
        );
        policies.set(list.clone(), list_params(w, recipients));
        let args = rule_args(
            w,
            &a,
            account::ContextRuleType::CallContract(w.token.clone()),
            policies,
        );
        a.rule_id = add_rule(w, args, 900).expect("the owner grants the allowance");
        Self { a, list }
    }

    fn pay(&self, to: &MuxedAddress, amount: i128, nonce: i64) -> bool {
        self.a.spend_to(&self.a.w.token, to, amount, nonce)
    }

    /// Calls `fn_name(recipient, rule, account)` on the list with an entry
    /// signed by the owner's chosen keys.
    fn owner_edits(&self, fn_name: &str, recipient: &Address, who: Who, nonce: i64) -> bool {
        let w = self.a.w;
        let args: Vec<Val> = (recipient.clone(), self.a.rule_id, w.account.clone()).into_val(&w.e);
        w.e.set_auths(&[w.entry(&self.list, fn_name, args.clone(), who, nonce)]);
        let ok =
            w.e.try_invoke_contract::<(), soroban_sdk::Error>(
                &self.list,
                &Symbol::new(&w.e, fn_name),
                args,
            )
            .is_ok();
        w.e.set_auths(&[]);
        ok
    }

    fn recipients(&self) -> Vec<Address> {
        recipient_allowlist_policy::Client::new(&self.a.w.e, &self.list)
            .get_recipients(&self.a.rule_id, &self.a.w.account)
    }
}

#[test]
fn the_limited_key_pays_listed_recipients_and_no_one_else() {
    let w = world();
    let shop = Address::generate(&w.e);
    let stranger = Address::generate(&w.e);
    let l = Listed::grant(&w, &[shop.clone()]);

    assert!(l.pay(&MuxedAddress::from(&shop), 30, 1));
    assert!(
        !l.pay(&MuxedAddress::from(&stranger), 30, 2),
        "the stranger is not on the list"
    );
    assert_eq!(w.token_client().balance(&shop), 30);
    assert_eq!(w.token_client().balance(&stranger), 0);
    assert_eq!(w.token_client().balance(&w.account), 970);
}

#[test]
fn the_spending_limit_still_applies_to_listed_recipients() {
    let w = world();
    let shop = Address::generate(&w.e);
    let l = Listed::grant(&w, &[shop.clone()]);
    let to = MuxedAddress::from(&shop);

    assert!(l.pay(&to, 60, 1));
    assert!(!l.pay(&to, 41, 2), "60 + 41 is over the limit of 100");
    assert!(l.pay(&to, 40, 3), "60 + 40 is exactly the limit");
    assert_eq!(w.token_client().balance(&shop), 100);
}

/// The Stellar Asset Contract's error for a classic account with no trustline.
/// Getting it back means the payment passed authorization, the policies
/// included, and failed only at the token.
const TRUSTLINE_MISSING: u32 = 13;

impl<'a> Listed<'a> {
    /// The error a payment by the allowance key fails with, if it fails.
    fn pay_error(&self, to: &MuxedAddress, amount: i128, nonce: i64) -> Option<soroban_sdk::Error> {
        let w = self.a.w;
        let args: Vec<Val> = (w.account.clone(), to.clone(), amount).into_val(&w.e);
        w.e.set_auths(&[self.a.entry(&w.token, "transfer", args, nonce)]);
        let result = TokenClient::new(&w.e, &w.token).try_transfer(&w.account, to, &amount);
        w.e.set_auths(&[]);
        match result {
            Err(Ok(error)) => Some(error),
            Err(Err(_)) => Some(soroban_sdk::Error::from_contract_error(u32::MAX)),
            Ok(_) => None,
        }
    }
}

#[test]
fn a_muxed_recipient_counts_as_its_base_address() {
    let w = world();
    // A contract that tells deposits apart by ID: a muxed contract address.
    let vault = Address::generate(&w.e);
    // An exchange account that does the same with muxed account addresses.
    let exchange = MuxedAddress::generate(&w.e);
    let l = Listed::grant(&w, &[vault.clone(), exchange.address()]);

    assert!(
        l.pay(&MuxedAddress::new(&vault, 42), 10, 1),
        "an ID under a listed contract"
    );
    assert!(l.pay(&MuxedAddress::new(&vault, 43), 10, 2), "another ID");
    assert_eq!(w.token_client().balance(&vault), 20);
    assert!(
        !l.pay(&MuxedAddress::new(&Address::generate(&w.e), 42), 10, 3),
        "an ID does not make an unlisted contract listed"
    );

    // The test account has no trustline for the test token, so the token
    // itself refuses the deposit. Its error shows the list let it through.
    let trustline_missing = soroban_sdk::Error::from_contract_error(TRUSTLINE_MISSING);
    assert_eq!(
        l.pay_error(&MuxedAddress::new(&exchange, 7), 10, 4),
        Some(trustline_missing),
        "an ID under a listed account passes the list"
    );
    let unlisted = l.pay_error(&MuxedAddress::generate(&w.e), 10, 5);
    assert!(unlisted.is_some());
    assert_ne!(
        unlisted,
        Some(trustline_missing),
        "an unlisted account is refused before the token is reached"
    );
}

#[test]
fn the_owner_changes_the_list_with_both_keys_only() {
    let w = world();
    let shop = Address::generate(&w.e);
    let cafe = Address::generate(&w.e);
    let l = Listed::grant(&w, &[shop.clone()]);
    assert!(!l.pay(&MuxedAddress::from(&cafe), 5, 1));

    assert!(
        !l.owner_edits("add_recipient", &cafe, Who::PasskeyOnly, 2),
        "the passkey alone cannot add a recipient"
    );
    assert!(
        !l.owner_edits("add_recipient", &cafe, Who::QuantumOnly, 3),
        "the quantum key alone cannot add a recipient"
    );
    assert!(l.owner_edits("add_recipient", &cafe, Who::Both, 4));
    assert!(l.pay(&MuxedAddress::from(&cafe), 5, 5));
    assert!(
        !l.owner_edits("add_recipient", &cafe, Who::Both, 6),
        "already listed"
    );

    assert!(l.owner_edits("remove_recipient", &cafe, Who::Both, 7));
    assert!(
        !l.pay(&MuxedAddress::from(&cafe), 5, 8),
        "removed recipients are refused again"
    );
    assert_eq!(l.recipients(), Vec::from_array(&w.e, [shop.clone()]));

    // Removing the last recipient leaves an empty list: a pause.
    assert!(l.owner_edits("remove_recipient", &shop, Who::Both, 9));
    assert!(!l.pay(&MuxedAddress::from(&shop), 5, 10));
    assert_eq!(l.recipients().len(), 0);
}

#[test]
fn the_limited_key_cannot_change_the_list() {
    let w = world();
    let shop = Address::generate(&w.e);
    let thief = Address::generate(&w.e);
    let l = Listed::grant(&w, &[shop.clone()]);
    let add = Symbol::new(&w.e, "add_recipient");
    let args: Vec<Val> = (thief.clone(), l.a.rule_id, w.account.clone()).into_val(&w.e);

    // Signed by the allowance key under its own rule, which covers the token
    // contract only, not the list.
    w.e.set_auths(&[l.a.entry(&l.list, "add_recipient", args.clone(), 1)]);
    assert!(w
        .e
        .try_invoke_contract::<(), soroban_sdk::Error>(&l.list, &add, args.clone())
        .is_err());

    // With no signature at all.
    w.e.set_auths(&[]);
    assert!(w
        .e
        .try_invoke_contract::<(), soroban_sdk::Error>(&l.list, &add, args)
        .is_err());

    assert_eq!(l.recipients(), Vec::from_array(&w.e, [shop]));
    assert!(!l.pay(&MuxedAddress::from(&thief), 1, 2));
}

#[test]
fn the_owner_is_not_limited_by_the_list() {
    let w = world();
    let shop = Address::generate(&w.e);
    let friend = Address::generate(&w.e);
    let _l = Listed::grant(&w, &[shop]);

    // Both owner keys, under the wallet's own rule.
    let args: Vec<Val> = (w.account.clone(), friend.clone(), 500_i128).into_val(&w.e);
    w.e.set_auths(&[w.entry(&w.token, "transfer", args, Who::Both, 1)]);
    w.token_client().transfer(&w.account, &friend, &500);
    assert_eq!(w.token_client().balance(&friend), 500);
}

#[test]
fn on_its_own_the_list_refuses_anything_but_a_transfer() {
    // The list without the spending limit, so nothing else refuses for it.
    let w = world();
    let shop = Address::generate(&w.e);
    let mut a = Allowance::unsigned(&w);
    let list = w.e.register(recipient_allowlist_policy::WASM, ());
    let mut policies: Map<Address, Val> = Map::new(&w.e);
    policies.set(list, list_params(&w, &[shop.clone()]));
    let args = rule_args(
        &w,
        &a,
        account::ContextRuleType::CallContract(w.token.clone()),
        policies,
    );
    a.rule_id = add_rule(&w, args, 900).expect("the owner grants the allowance");

    assert!(a.spend_to(&w.token, &MuxedAddress::from(&shop), 10, 1));
    assert!(!a.spend_to(
        &w.token,
        &MuxedAddress::from(&Address::generate(&w.e)),
        10,
        2
    ));

    // An approval would let a listed shop pull money later, outside the list's
    // view, so it is refused even for a listed spender.
    let until = w.e.ledger().sequence() + 100;
    let args: Vec<Val> = (w.account.clone(), shop.clone(), 50_i128, until).into_val(&w.e);
    w.e.set_auths(&[a.entry(&w.token, "approve", args, 3)]);
    assert!(TokenClient::new(&w.e, &w.token)
        .try_approve(&w.account, &shop, &50, &until)
        .is_err());
    w.e.set_auths(&[]);
}

/// Whether the owner can install a list built by `recipients` on a new rule.
/// Each try gets a fresh wallet, so nonces never collide.
fn installs(rule_for_any_contract: bool, recipients: impl Fn(&World) -> StdVec<Address>) -> bool {
    let w = world();
    let a = Allowance::unsigned(&w);
    let list = w.e.register(recipient_allowlist_policy::WASM, ());
    let mut policies: Map<Address, Val> = Map::new(&w.e);
    policies.set(list, list_params(&w, &recipients(&w)));
    let context_type = if rule_for_any_contract {
        account::ContextRuleType::Default
    } else {
        account::ContextRuleType::CallContract(w.token.clone())
    };
    add_rule(&w, rule_args(&w, &a, context_type, policies), 900).is_some()
}

#[test]
fn a_list_must_be_sound_and_go_on_a_rule_for_one_token() {
    let one = |w: &World| std::vec![Address::generate(&w.e)];
    assert!(
        installs(false, one),
        "control: one recipient on a token rule"
    );
    assert!(!installs(true, one), "a rule for any contract");
    assert!(!installs(false, |_| std::vec![]), "an empty list");
    assert!(
        !installs(false, |w| {
            let a = Address::generate(&w.e);
            std::vec![a.clone(), a]
        }),
        "a repeated address"
    );
    assert!(
        installs(false, |w| (0..20)
            .map(|_| Address::generate(&w.e))
            .collect()),
        "twenty recipients is the most"
    );
    assert!(
        !installs(false, |w| (0..21)
            .map(|_| Address::generate(&w.e))
            .collect()),
        "twenty-one is too many"
    );
}

#[test]
fn removing_the_allowance_removes_its_list() {
    let w = world();
    let shop = Address::generate(&w.e);
    let l = Listed::grant(&w, &[shop.clone()]);

    let args: Vec<Val> = (l.a.rule_id,).into_val(&w.e);
    w.e.set_auths(&[w.entry(&w.account, "remove_context_rule", args, Who::Both, 1)]);
    w.account_client().remove_context_rule(&l.a.rule_id);
    w.e.set_auths(&[]);

    assert!(recipient_allowlist_policy::Client::new(&w.e, &l.list)
        .try_get_recipients(&l.a.rule_id, &w.account)
        .is_err());
    assert!(!l.pay(&MuxedAddress::from(&shop), 1, 2));
}

// ---- Against the SDK: fixtures/interop.json, section "allowlist" ----

#[test]
fn the_account_accepts_the_sdks_grant_with_a_recipient_list() {
    use crate::harness::{
        ed25519_verifier, factory, mldsa_verifier, spending_limit_policy, webauthn_verifier,
        Passkey, QuantumKey,
    };
    use soroban_sdk::{
        auth::{Context, ContractContext},
        testutils::Ledger as _,
        xdr::{Limits, ReadXdr, ScVal},
        BytesN, Env, TryFromVal,
    };

    let f: serde_json::Value =
        serde_json::from_str(include_str!("../fixtures/interop.json")).unwrap();
    let (a, l) = (&f["allowance"], &f["allowlist"]);
    let bytes = |v: &serde_json::Value, k: &str| hex::decode(v[k].as_str().unwrap()).unwrap();
    let addr = |e: &Env, s: &str| Address::from_string(&String::from_str(e, s));
    let field = |v: &serde_json::Value, k: &str| v[k].as_str().unwrap().to_owned();

    let e = Env::default();
    e.ledger()
        .with_mut(|x| x.network_id = bytes(&f, "networkId").try_into().unwrap());
    let webauthn = addr(&e, &field(&f, "webauthnVerifier"));
    let mldsa = addr(&e, &field(&f, "mldsaVerifier"));
    let factory_addr = addr(&e, &field(&f, "factory"));
    e.register_at(&webauthn, webauthn_verifier::WASM, ());
    e.register_at(&mldsa, mldsa_verifier::WASM, ());
    e.register_at(
        &addr(&e, &field(a, "ed25519Verifier")),
        ed25519_verifier::WASM,
        (),
    );
    e.register_at(
        &addr(&e, &field(a, "policy")),
        spending_limit_policy::WASM,
        (),
    );
    e.register_at(
        &addr(&e, &field(l, "listPolicy")),
        recipient_allowlist_policy::WASM,
        (),
    );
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
    assert_eq!(w.account, addr(&w.e, &field(&f, "account")));

    // The grant, with the arguments exactly as the SDK encoded them. The
    // account refuses a policy map that is not in the network's order.
    let mut vals: Vec<Val> = Vec::new(&w.e);
    for x in l["grantArgsXdr"].as_array().unwrap() {
        let v = ScVal::from_xdr_base64(x.as_str().unwrap(), Limits::none()).unwrap();
        vals.push_back(Val::try_from_val(&w.e, &v).unwrap());
    }
    let rule_id = add_rule(&w, vals, 1).expect("the account accepts the SDK's grant");
    assert_eq!(rule_id, a["ruleId"].as_u64().unwrap() as u32);
    assert_eq!(
        w.account_client().get_context_rule(&rule_id).policies.len(),
        2
    );

    // The SDK's allowance credential (same key, same rule) pays the listed
    // recipients and nobody else.
    let token = addr(&w.e, &field(a, "token"));
    let payload = BytesN::from_array(&w.e, &bytes(&f, "signaturePayload").try_into().unwrap());
    let credential =
        ScVal::from_xdr_base64(a["credentialXdr"].as_str().unwrap(), Limits::none()).unwrap();
    let credential = Val::try_from_val(&w.e, &credential).unwrap();
    let check = |to: &Address, amount: i128| {
        let context = Vec::from_array(
            &w.e,
            [Context::Contract(ContractContext {
                contract: token.clone(),
                fn_name: Symbol::new(&w.e, "transfer"),
                args: (w.account.clone(), to.clone(), amount).into_val(&w.e),
            })],
        );
        w.e.try_invoke_contract_check_auth::<soroban_sdk::Error>(
            &w.account, &payload, credential, &context,
        )
        .is_ok()
    };
    for r in l["recipients"].as_array().unwrap() {
        assert!(
            check(&addr(&w.e, r.as_str().unwrap()), 10),
            "a listed recipient"
        );
    }
    assert!(
        !check(&Address::generate(&w.e), 10),
        "an unlisted recipient"
    );
}
