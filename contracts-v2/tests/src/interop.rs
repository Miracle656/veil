//! The client and the contracts agree, byte for byte.
//!
//! `fixtures/interop.json` is written by the SDK's v2 module (TypeScript, with
//! a real ML-DSA-65 library). These tests rebuild the same wallet from the same
//! keys in the test host and check that the factory deploys to the address the
//! SDK predicted, that the account computes the digest the SDK signed, and that
//! the account accepts the SDK's credential.
//!
//! Regenerate with `npm run v2:fixture` in `sdk/`.
extern crate std;

use soroban_sdk::{
    testutils::Ledger as _,
    xdr::{Limits, ReadXdr, ScVal},
    Address, Bytes, BytesN, Env, Map, String, TryFromVal, Val, Vec,
};

use crate::harness::{
    account, factory, mldsa_verifier, webauthn_verifier, AuthDigestPreimage, Passkey, QuantumKey,
    Signer, World,
};

struct Fixture(serde_json::Value);

impl Fixture {
    fn load() -> Self {
        Self(serde_json::from_str(include_str!("../fixtures/interop.json")).unwrap())
    }
    fn str(&self, k: &str) -> &str {
        self.0[k].as_str().unwrap()
    }
    fn bytes(&self, k: &str) -> std::vec::Vec<u8> {
        hex::decode(self.str(k)).unwrap()
    }
    fn address(&self, e: &Env, k: &str) -> Address {
        Address::from_string(&String::from_str(e, self.str(k)))
    }
}

/// The fixture's world: same network id, same contract addresses, same keys.
fn world(f: &Fixture) -> World {
    let e = Env::default();
    e.ledger().with_mut(|l| l.network_id = f.bytes("networkId").try_into().unwrap());

    let webauthn = f.address(&e, "webauthnVerifier");
    let mldsa = f.address(&e, "mldsaVerifier");
    let factory_addr = f.address(&e, "factory");
    e.register_at(&webauthn, webauthn_verifier::WASM, ());
    e.register_at(&mldsa, mldsa_verifier::WASM, ());
    let account_hash = e.deployer().upload_contract_wasm(account::WASM);
    e.register_at(&factory_addr, factory::WASM, (account_hash,));

    World::assemble(e, webauthn, mldsa, factory_addr, Passkey::new(7), QuantumKey::new(9))
}

#[test]
fn the_sdk_derives_the_same_keys() {
    let f = Fixture::load();
    assert_eq!(Passkey::new(7).public_key().to_vec(), f.bytes("passkeyPublicKey"));
    assert_eq!(QuantumKey::new(9).public_key(), f.bytes("quantumPublicKey"));
}

#[test]
fn the_factory_deploys_where_the_sdk_predicted() {
    let f = Fixture::load();
    let w = world(&f);
    assert_eq!(w.account, f.address(&w.e, "account"));
    assert_eq!(
        w.factory_client().predict_address(&w.factory_signers(), &Map::new(&w.e), &0),
        f.address(&w.e, "account")
    );
}

#[test]
fn the_account_computes_the_digest_the_sdk_signed() {
    let f = Fixture::load();
    let w = world(&f);
    let payload = BytesN::from_array(&w.e, &f.bytes("signaturePayload").try_into().unwrap());
    let digest = w.account_client().auth_digest(&AuthDigestPreimage {
        account: w.account.clone(),
        signature_payload: payload,
        context_rule_ids: Vec::from_array(&w.e, [0u32]),
    });
    assert_eq!(digest.to_array().to_vec(), f.bytes("digest"));
}

#[test]
fn the_account_accepts_the_sdks_credential() {
    let f = Fixture::load();
    let w = world(&f);
    let payload = BytesN::from_array(&w.e, &f.bytes("signaturePayload").try_into().unwrap());
    let credential = ScVal::from_xdr_base64(f.str("credentialXdr"), Limits::none()).unwrap();
    let credential = Val::try_from_val(&w.e, &credential).unwrap();

    w.e.try_invoke_contract_check_auth::<soroban_sdk::Error>(
        &w.account,
        &payload,
        credential,
        &w.transfer_context(),
    )
    .expect("the SDK's hybrid credential must authorize");

    // And the same credential does not authorize a different payload.
    let other = BytesN::from_array(&w.e, &[6; 32]);
    assert!(w
        .e
        .try_invoke_contract_check_auth::<soroban_sdk::Error>(
            &w.account,
            &other,
            credential,
            &w.transfer_context()
        )
        .is_err());

    // Keep the unused-import lint honest: signers are what the SDK said.
    let rule = w.account_client().get_context_rule(&0);
    assert!(rule.signers.contains(Signer::External(
        w.mldsa_verifier.clone(),
        Bytes::from_slice(&w.e, &w.quantum.key_hash())
    )));
}
