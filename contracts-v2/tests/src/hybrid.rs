//! The wallet as a whole: both keys are needed, every time.
extern crate std;

use soroban_sdk::{testutils::Address as _, Address, Bytes, BytesN, IntoVal, Map, Vec};

use crate::harness::{
    Passkey, QuantumKey, Signer, Who, World, ANDROID_ORIGIN, MLDSA_CONTEXT, WEB_ORIGIN,
};

#[test]
fn factory_deploys_at_the_predicted_address_once() {
    let w = World::new();
    let predicted = w.factory_client().predict_address(&w.factory_signers(), &Map::new(&w.e), &0);
    assert_eq!(predicted, w.account);

    let rule = w.account_client().get_context_rule(&0);
    assert_eq!(rule.signers.len(), 2);
    assert_eq!(rule.policies.len(), 0);

    // The same signers and salt cannot be deployed twice.
    assert!(w.factory_client().try_deploy(&w.factory_signers(), &Map::new(&w.e), &0).is_err());
    // A different salt deploys elsewhere. Veil never uses this for a user's
    // second account: both would store the same keys and be publicly linked.
    let second = w.deploy(1);
    assert_ne!(second, w.account);
}

#[test]
fn both_signatures_authorize() {
    let w = World::new();
    let payload = BytesN::from_array(&w.e, &[5; 32]);
    let digest = w.digest(&payload);
    let sigs = [
        (w.passkey_signer(), w.passkey.sign(&w.e, &digest)),
        (w.quantum_signer(), w.quantum.sign(&w.e, &digest)),
    ];
    assert!(w.check_auth(&payload, &sigs, &w.transfer_context()));
}

/// The v1 wallet stored one origin when it was deployed and refused every
/// assertion from anywhere else, so a wallet first deployed by the Android app
/// could never approve a contract call in a browser. v2 stores no origin: one
/// wallet, made once, takes the same passkey from the website, the Android app
/// (whichever key the build was signed with) and an iPhone.
#[test]
fn one_wallet_signs_from_the_website_the_android_app_and_an_iphone() {
    let w = World::new();
    let android = r#","androidPackageName":"xyz.useveilapp.app""#;
    let platforms = [
        ("website", WEB_ORIGIN, ""),
        ("android app", ANDROID_ORIGIN, android),
        ("android app, another signing key", "android:apk-key-hash:AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA", android),
        ("iphone app", WEB_ORIGIN, ""),
    ];
    for (i, (name, origin, extra)) in platforms.iter().enumerate() {
        let payload = BytesN::from_array(&w.e, &[i as u8 + 1; 32]);
        let digest = w.digest(&payload);
        let sigs = [
            (w.passkey_signer(), w.passkey.sign_as(&w.e, &digest, origin, extra)),
            (w.quantum_signer(), w.quantum.sign(&w.e, &digest)),
        ];
        assert!(w.check_auth(&payload, &sigs, &w.transfer_context()), "{name} was refused");
    }

    // Nothing about the platform goes into the address either: the factory is
    // given the two keys and a salt, and no origin.
    let predicted = w.factory_client().predict_address(&w.factory_signers(), &Map::new(&w.e), &0);
    assert_eq!(predicted, w.account);
}

/// Dropping the origin check does not loosen what the passkey signs: an
/// Android assertion over one payload is still refused for another.
#[test]
fn an_android_assertion_does_not_replay_on_another_payload() {
    let w = World::new();
    let payload = BytesN::from_array(&w.e, &[5; 32]);
    let other = BytesN::from_array(&w.e, &[6; 32]);
    let sigs = [
        (w.passkey_signer(), w.passkey.sign_as(&w.e, &w.digest(&payload), ANDROID_ORIGIN, "")),
        (w.quantum_signer(), w.quantum.sign(&w.e, &w.digest(&other))),
    ];
    assert!(!w.check_auth(&other, &sigs, &w.transfer_context()));
}

#[test]
fn passkey_alone_is_refused() {
    let w = World::new();
    let payload = BytesN::from_array(&w.e, &[5; 32]);
    let digest = w.digest(&payload);
    let sigs = [(w.passkey_signer(), w.passkey.sign(&w.e, &digest))];
    assert!(!w.check_auth(&payload, &sigs, &w.transfer_context()));
}

#[test]
fn quantum_key_alone_is_refused() {
    let w = World::new();
    let payload = BytesN::from_array(&w.e, &[5; 32]);
    let digest = w.digest(&payload);
    let sigs = [(w.quantum_signer(), w.quantum.sign(&w.e, &digest))];
    assert!(!w.check_auth(&payload, &sigs, &w.transfer_context()));
}

#[test]
fn no_signatures_are_refused() {
    let w = World::new();
    let payload = BytesN::from_array(&w.e, &[5; 32]);
    assert!(!w.check_auth(&payload, &[], &w.transfer_context()));
}

/// A quantum attacker who has broken the passkey (P-256) still cannot spend.
#[test]
fn a_forged_quantum_half_is_refused() {
    let w = World::new();
    let payload = BytesN::from_array(&w.e, &[5; 32]);
    let digest = w.digest(&payload);
    let attacker = QuantumKey::new(66);

    // Attacker's key, attacker's valid signature, presented as the victim's signer.
    let sigs = [
        (w.passkey_signer(), w.passkey.sign(&w.e, &digest)),
        (w.quantum_signer(), attacker.sign(&w.e, &digest)),
    ];
    assert!(!w.check_auth(&payload, &sigs, &w.transfer_context()));

    // Attacker registers nothing but claims a signer of their own.
    let own = Signer::External(
        w.mldsa_verifier.clone(),
        Bytes::from_slice(&w.e, &attacker.key_hash()),
    );
    let sigs = [
        (w.passkey_signer(), w.passkey.sign(&w.e, &digest)),
        (own, attacker.sign(&w.e, &digest)),
    ];
    assert!(!w.check_auth(&payload, &sigs, &w.transfer_context()));
}

/// Someone who has stolen the quantum key but not the passkey cannot spend.
#[test]
fn a_forged_passkey_half_is_refused() {
    let w = World::new();
    let payload = BytesN::from_array(&w.e, &[5; 32]);
    let digest = w.digest(&payload);
    let sigs = [
        (w.passkey_signer(), Passkey::new(66).sign(&w.e, &digest)),
        (w.quantum_signer(), w.quantum.sign(&w.e, &digest)),
    ];
    assert!(!w.check_auth(&payload, &sigs, &w.transfer_context()));
}

#[test]
fn signatures_do_not_replay_on_another_payload_or_another_wallet() {
    let w = World::new();
    let payload = BytesN::from_array(&w.e, &[5; 32]);
    let digest = w.digest(&payload);
    let sigs = [
        (w.passkey_signer(), w.passkey.sign(&w.e, &digest)),
        (w.quantum_signer(), w.quantum.sign(&w.e, &digest)),
    ];
    // Another transaction.
    let other = BytesN::from_array(&w.e, &[6; 32]);
    assert!(!w.check_auth(&other, &sigs, &w.transfer_context()));

    // The same owner's second wallet: the digest binds the account address.
    let second = w.deploy(1);
    let ok = w
        .e
        .try_invoke_contract_check_auth::<soroban_sdk::Error>(
            &second,
            &payload,
            w.payload(&sigs),
            &w.transfer_context(),
        )
        .is_ok();
    assert!(!ok);
}

#[test]
fn a_quantum_signature_over_the_raw_payload_is_refused() {
    let w = World::new();
    let payload = BytesN::from_array(&w.e, &[5; 32]);
    let digest = w.digest(&payload);
    // Signs the host payload instead of the account's digest.
    let wrong = w.quantum.sig_data(&w.e, &w.quantum.sign_raw(&payload.to_array(), MLDSA_CONTEXT));
    let sigs = [(w.passkey_signer(), w.passkey.sign(&w.e, &digest)), (w.quantum_signer(), wrong)];
    assert!(!w.check_auth(&payload, &sigs, &w.transfer_context()));
}

/// The real path: a token transfer out of the wallet with submitted
/// authorization entries, and the resources it uses.
#[test]
fn a_real_transfer_needs_both_keys() {
    let w = World::new();
    let to = Address::generate(&w.e);
    let args: Vec<soroban_sdk::Val> = (w.account.clone(), to.clone(), 10_i128).into_val(&w.e);

    for who in [Who::PasskeyOnly, Who::QuantumOnly] {
        w.e.set_auths(&[w.entry(&w.token, "transfer", args.clone(), who, 1)]);
        assert!(w.token_client().try_transfer(&w.account, &to, &10).is_err());
    }
    w.e.set_auths(&[]);
    assert!(w.token_client().try_transfer(&w.account, &to, &10).is_err());
    assert_eq!(w.token_client().balance(&to), 0);

    w.e.set_auths(&[w.entry(&w.token, "transfer", args.clone(), Who::Both, 2)]);
    w.token_client().transfer(&w.account, &to, &10);
    let r = w.e.cost_estimate().resources();
    std::println!("hybrid transfer resources: {r:?}");
    assert_eq!(w.token_client().balance(&to), 10);
    assert_eq!(w.token_client().balance(&w.account), 990);

    // The same entry cannot be used twice.
    w.e.set_auths(&[w.entry(&w.token, "transfer", args, Who::Both, 2)]);
    assert!(w.token_client().try_transfer(&w.account, &to, &10).is_err());
}
