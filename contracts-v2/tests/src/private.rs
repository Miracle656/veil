//! Private accounts: the same account contract and factory, with a signer
//! pair that exists nowhere else (a per-account Ed25519 key and a per-account
//! ML-DSA-65 key). See docs/adr/0007-private-accounts.md.
extern crate std;

use ed25519_dalek::{Signer as _, SigningKey};
use sha2::{Digest, Sha256};
use soroban_sdk::{
    testutils::Address as _,
    token::{StellarAssetClient, TokenClient},
    xdr::{
        self, HashIdPreimage, HashIdPreimageSorobanAuthorization, InvokeContractArgs, Limits,
        ReadXdr, ScVal, SorobanAddressCredentials, SorobanAuthorizationEntry,
        SorobanAuthorizedFunction, SorobanAuthorizedInvocation, SorobanCredentials, WriteXdr,
    },
    Address, Bytes, BytesN, Env, FromVal, IntoVal, Map, String, TryFromVal, Val, Vec,
};
use std::vec::Vec as StdVec;

use crate::harness::{
    account, ed25519_verifier, factory, mldsa_verifier, AuthDigestPreimage, AuthPayload,
    QuantumKey, Signer, World,
};

/// One private account next to a main wallet, on the same factory.
struct Private<'a> {
    w: &'a World,
    ed25519_verifier: Address,
    classical: SigningKey,
    quantum: QuantumKey,
    account: Address,
}

#[derive(Clone, Copy, PartialEq)]
enum Who {
    Both,
    ClassicalOnly,
    QuantumOnly,
}

impl<'a> Private<'a> {
    fn new(w: &'a World, ed25519_verifier: &Address, seed: u8) -> Self {
        let mut p = Self {
            w,
            ed25519_verifier: ed25519_verifier.clone(),
            classical: SigningKey::from_bytes(&[seed; 32]),
            quantum: QuantumKey::new(seed.wrapping_add(100)),
            account: w.factory.clone(),
        };
        let signers: Vec<factory::Signer> = Vec::from_val(&w.e, &p.signers().to_val());
        p.account = w.factory_client().deploy(&signers, &Map::new(&w.e), &0);
        w.e.mock_all_auths();
        StellarAssetClient::new(&w.e, &w.token).mint(&p.account, &500);
        w.e.set_auths(&[]);
        p
    }

    fn classical_signer(&self) -> Signer {
        Signer::External(
            self.ed25519_verifier.clone(),
            Bytes::from_slice(&self.w.e, self.classical.verifying_key().as_bytes()),
        )
    }

    fn quantum_signer(&self) -> Signer {
        Signer::External(
            self.w.mldsa_verifier.clone(),
            Bytes::from_slice(&self.w.e, &self.quantum.key_hash()),
        )
    }

    fn signers(&self) -> Vec<Signer> {
        Vec::from_array(&self.w.e, [self.classical_signer(), self.quantum_signer()])
    }

    fn digest(&self, signature_payload: &BytesN<32>) -> BytesN<32> {
        account::Client::new(&self.w.e, &self.account).auth_digest(&AuthDigestPreimage {
            account: self.account.clone(),
            signature_payload: signature_payload.clone(),
            context_rule_ids: Vec::from_array(&self.w.e, [0u32]),
        })
    }

    fn credential(&self, signature_payload: &BytesN<32>, who: Who) -> Val {
        let e = &self.w.e;
        let digest = self.digest(signature_payload);
        let mut signers = Map::new(e);
        if who != Who::QuantumOnly {
            // The Ed25519 verifier takes the raw 64-byte signature.
            let sig = self.classical.sign(&digest.to_array()).to_bytes();
            signers.set(self.classical_signer(), Bytes::from_slice(e, &sig));
        }
        if who != Who::ClassicalOnly {
            signers.set(self.quantum_signer(), self.quantum.sign(e, &digest));
        }
        AuthPayload { signers, context_rule_ids: Vec::from_array(e, [0u32]) }.into_val(e)
    }

    fn check_auth(&self, signature_payload: &BytesN<32>, who: Who) -> bool {
        self.w
            .e
            .try_invoke_contract_check_auth::<soroban_sdk::Error>(
                &self.account,
                signature_payload,
                self.credential(signature_payload, who),
                &self.w.transfer_context(),
            )
            .is_ok()
    }

    /// A real authorization entry for `token.transfer(account, to, amount)`.
    fn transfer_entry(&self, to: &Address, amount: i128, who: Who, nonce: i64) -> SorobanAuthorizationEntry {
        let e = &self.w.e;
        let args: Vec<Val> = (self.account.clone(), to.clone(), amount).into_val(e);
        let sc_args: StdVec<ScVal> = args.iter().map(|v| ScVal::try_from_val(e, &v).unwrap()).collect();
        let invocation = SorobanAuthorizedInvocation {
            function: SorobanAuthorizedFunction::ContractFn(InvokeContractArgs {
                contract_address: (&self.w.token).try_into().unwrap(),
                function_name: "transfer".try_into().unwrap(),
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
        let credential = self.credential(&BytesN::from_array(e, &hash), who);
        SorobanAuthorizationEntry {
            credentials: SorobanCredentials::Address(SorobanAddressCredentials {
                address: (&self.account).try_into().unwrap(),
                nonce,
                signature_expiration_ledger: expiration,
                signature: ScVal::try_from_val(e, &credential).unwrap(),
            }),
            root_invocation: invocation,
        }
    }
}

fn ed25519(w: &World) -> Address {
    w.e.register(ed25519_verifier::WASM, ())
}

#[test]
fn a_private_account_needs_both_of_its_keys() {
    let w = World::new();
    let p = Private::new(&w, &ed25519(&w), 21);
    let payload = BytesN::from_array(&w.e, &[5; 32]);
    assert!(p.check_auth(&payload, Who::Both));
    assert!(!p.check_auth(&payload, Who::ClassicalOnly));
    assert!(!p.check_auth(&payload, Who::QuantumOnly));
}

#[test]
fn a_private_account_moves_money_with_a_real_entry() {
    let w = World::new();
    let p = Private::new(&w, &ed25519(&w), 21);
    let to = Address::generate(&w.e);
    let token = TokenClient::new(&w.e, &w.token);

    for who in [Who::ClassicalOnly, Who::QuantumOnly] {
        w.e.set_auths(&[p.transfer_entry(&to, 10, who, 1)]);
        assert!(token.try_transfer(&p.account, &to, &10).is_err());
    }
    w.e.set_auths(&[p.transfer_entry(&to, 10, Who::Both, 2)]);
    token.transfer(&p.account, &to, &10);
    let r = w.e.cost_estimate().resources();
    std::println!("private transfer resources: {r:?}");
    assert_eq!(token.balance(&to), 10);
    assert_eq!(token.balance(&p.account), 490);

    // Replay is refused.
    w.e.set_auths(&[p.transfer_entry(&to, 10, Who::Both, 2)]);
    assert!(token.try_transfer(&p.account, &to, &10).is_err());
}

#[test]
fn the_keys_of_one_account_do_not_open_another() {
    let w = World::new();
    let v = ed25519(&w);
    let a = Private::new(&w, &v, 21);
    let b = Private::new(&w, &v, 22);
    let payload = BytesN::from_array(&w.e, &[5; 32]);

    // b's keys, presented to a.
    let forged = b.credential(&payload, Who::Both);
    assert!(w
        .e
        .try_invoke_contract_check_auth::<soroban_sdk::Error>(&a.account, &payload, forged, &w.transfer_context())
        .is_err());

    // The main wallet's keys do not open a private account either.
    let digest = a.digest(&payload);
    let main = w.payload(&[
        (w.passkey_signer(), w.passkey.sign(&w.e, &digest)),
        (w.quantum_signer(), w.quantum.sign(&w.e, &digest)),
    ]);
    assert!(w
        .e
        .try_invoke_contract_check_auth::<soroban_sdk::Error>(&a.account, &payload, main, &w.transfer_context())
        .is_err());
}

/// What an observer can read from the ledger: each account's stored signers.
/// Nothing stored on one of a user's accounts appears on another.
#[test]
fn accounts_of_one_user_store_nothing_in_common() {
    let w = World::new();
    let v = ed25519(&w);
    let a = Private::new(&w, &v, 21);
    let b = Private::new(&w, &v, 22);

    let key_data = |account: &Address| -> StdVec<StdVec<u8>> {
        let rule = account::Client::new(&w.e, account).get_context_rule(&0);
        assert_eq!(rule.signers.len(), 2);
        assert_eq!(rule.policies.len(), 0);
        rule.signers
            .iter()
            .map(|s| match s {
                Signer::External(_, data) => data.iter().collect(),
                Signer::Delegated(_) => panic!("unexpected delegated signer"),
            })
            .collect()
    };
    let (main, ka, kb) = (key_data(&w.account), key_data(&a.account), key_data(&b.account));
    for x in &ka {
        assert!(!kb.contains(x) && !main.contains(x));
    }
    for x in &kb {
        assert!(!main.contains(x));
    }
    assert_ne!(a.account, b.account);
    assert_ne!(a.account, w.account);
}

// ---- Against the SDK: fixtures/interop.json, section "private" ----

#[test]
fn the_account_accepts_the_sdks_private_credential() {
    let f: serde_json::Value = serde_json::from_str(include_str!("../fixtures/interop.json")).unwrap();
    let p = &f["private"];
    let s = |v: &serde_json::Value, k: &str| -> std::string::String { v[k].as_str().unwrap().into() };
    let bytes = |v: &serde_json::Value, k: &str| hex::decode(v[k].as_str().unwrap()).unwrap();
    let addr = |e: &Env, v: &serde_json::Value, k: &str| Address::from_string(&String::from_str(e, v[k].as_str().unwrap()));

    let e = Env::default();
    {
        use soroban_sdk::testutils::Ledger as _;
        e.ledger().with_mut(|l| l.network_id = bytes(&f, "networkId").try_into().unwrap());
    }
    let (ed, mldsa, factory_addr) = (addr(&e, p, "ed25519Verifier"), addr(&e, &f, "mldsaVerifier"), addr(&e, &f, "factory"));
    e.register_at(&ed, ed25519_verifier::WASM, ());
    e.register_at(&mldsa, mldsa_verifier::WASM, ());
    let account_hash = e.deployer().upload_contract_wasm(account::WASM);
    e.register_at(&factory_addr, factory::WASM, (account_hash,));

    let quantum_hash: [u8; 32] = Sha256::digest(bytes(p, "quantumPublicKey")).into();
    let signers: Vec<factory::Signer> = Vec::from_array(
        &e,
        [
            factory::Signer::External(ed.clone(), Bytes::from_slice(&e, &bytes(p, "ed25519PublicKey"))),
            factory::Signer::External(mldsa.clone(), Bytes::from_slice(&e, &quantum_hash)),
        ],
    );
    let deployed = factory::Client::new(&e, &factory_addr).deploy(&signers, &Map::new(&e), &0);
    assert_eq!(deployed, addr(&e, p, "account"), "the SDK predicted a different address");

    let payload = BytesN::from_array(&e, &bytes(&f, "signaturePayload").try_into().unwrap());
    let digest = account::Client::new(&e, &deployed).auth_digest(&AuthDigestPreimage {
        account: deployed.clone(),
        signature_payload: payload.clone(),
        context_rule_ids: Vec::from_array(&e, [0u32]),
    });
    assert_eq!(digest.to_array().to_vec(), bytes(p, "digest"));

    let contexts = {
        use soroban_sdk::auth::{Context, ContractContext};
        let token = Address::generate(&e);
        Vec::from_array(
            &e,
            [Context::Contract(ContractContext {
                contract: token,
                fn_name: soroban_sdk::Symbol::new(&e, "transfer"),
                args: (deployed.clone(), Address::generate(&e), 10_i128).into_val(&e),
            })],
        )
    };
    let credential = ScVal::from_xdr_base64(s(p, "credentialXdr"), Limits::none()).unwrap();
    let credential = Val::try_from_val(&e, &credential).unwrap();
    e.try_invoke_contract_check_auth::<soroban_sdk::Error>(&deployed, &payload, credential, &contexts)
        .expect("the SDK's private-account credential must authorize");
    let other = BytesN::from_array(&e, &[6; 32]);
    assert!(e
        .try_invoke_contract_check_auth::<soroban_sdk::Error>(&deployed, &other, credential, &contexts)
        .is_err());
}
