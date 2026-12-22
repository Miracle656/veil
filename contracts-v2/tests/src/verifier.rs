//! The ML-DSA-65 verifier on its own.
extern crate std;

use soroban_sdk::{Bytes, Env};

use crate::harness::{mldsa_verifier, QuantumKey, MLDSA_CONTEXT};

fn setup() -> (Env, soroban_sdk::Address, QuantumKey, [u8; 32]) {
    let e = Env::default();
    let id = e.register(mldsa_verifier::WASM, ());
    (e, id, QuantumKey::new(1), [0x42; 32])
}

#[test]
fn accepts_a_valid_signature() {
    let (e, id, key, digest) = setup();
    let client = mldsa_verifier::Client::new(&e, &id);
    let sig = key.sig_data(&e, &key.sign_raw(&digest, MLDSA_CONTEXT));
    assert!(client.verify(
        &Bytes::from_slice(&e, &digest),
        &Bytes::from_slice(&e, &key.key_hash()),
        &sig
    ));
}

#[test]
fn rejects_a_signature_over_another_digest() {
    let (e, id, key, digest) = setup();
    let client = mldsa_verifier::Client::new(&e, &id);
    let sig = key.sig_data(&e, &key.sign_raw(&[0x43; 32], MLDSA_CONTEXT));
    assert!(client
        .try_verify(&Bytes::from_slice(&e, &digest), &Bytes::from_slice(&e, &key.key_hash()), &sig)
        .is_err());
}

#[test]
fn rejects_a_signature_made_under_another_context() {
    let (e, id, key, digest) = setup();
    let client = mldsa_verifier::Client::new(&e, &id);
    for ctx in [&b""[..], b"some-other-app"] {
        let sig = key.sig_data(&e, &key.sign_raw(&digest, ctx));
        assert!(client
            .try_verify(
                &Bytes::from_slice(&e, &digest),
                &Bytes::from_slice(&e, &key.key_hash()),
                &sig
            )
            .is_err());
    }
}

#[test]
fn rejects_a_tampered_signature() {
    let (e, id, key, digest) = setup();
    let client = mldsa_verifier::Client::new(&e, &id);
    let mut raw = key.sign_raw(&digest, MLDSA_CONTEXT);
    raw[100] ^= 1;
    let sig = key.sig_data(&e, &raw);
    assert!(client
        .try_verify(&Bytes::from_slice(&e, &digest), &Bytes::from_slice(&e, &key.key_hash()), &sig)
        .is_err());
}

/// The attack the key hash exists to stop: a valid signature from the
/// attacker's own key, presented against the victim's registered signer.
#[test]
fn rejects_another_keys_valid_signature() {
    let (e, id, victim, digest) = setup();
    let client = mldsa_verifier::Client::new(&e, &id);
    let attacker = QuantumKey::new(2);
    let sig = attacker.sig_data(&e, &attacker.sign_raw(&digest, MLDSA_CONTEXT));
    let err = client
        .try_verify(
            &Bytes::from_slice(&e, &digest),
            &Bytes::from_slice(&e, &victim.key_hash()),
            &sig,
        )
        .unwrap_err()
        .unwrap();
    assert_eq!(err, soroban_sdk::Error::from_contract_error(4103));
}

#[test]
fn rejects_malformed_inputs() {
    let (e, id, key, digest) = setup();
    let client = mldsa_verifier::Client::new(&e, &id);
    let good = key.sig_data(&e, &key.sign_raw(&digest, MLDSA_CONTEXT));
    let hash = Bytes::from_slice(&e, &key.key_hash());
    let d = Bytes::from_slice(&e, &digest);

    // Digest of the wrong length.
    assert!(client.try_verify(&Bytes::from_slice(&e, &digest[..31]), &hash, &good).is_err());
    // Key data that is not a 32-byte hash (for example a raw public key).
    assert!(client.try_verify(&d, &Bytes::from_slice(&e, &key.public_key()), &good).is_err());
    assert!(client.try_verify(&d, &Bytes::from_slice(&e, &[1u8; 31]), &good).is_err());
    // Signature data that is not the expected structure.
    assert!(client.try_verify(&d, &hash, &Bytes::from_slice(&e, &[0u8; 64])).is_err());
    assert!(client.try_verify(&d, &hash, &Bytes::new(&e)).is_err());
}

#[test]
fn canonical_key_is_the_hash_and_wrong_lengths_are_refused() {
    let (e, id, key, _) = setup();
    let client = mldsa_verifier::Client::new(&e, &id);
    let hash = Bytes::from_slice(&e, &key.key_hash());
    assert_eq!(client.canonicalize_key(&hash), hash);
    assert!(client.try_canonicalize_key(&Bytes::from_slice(&e, &[0u8; 33])).is_err());
    let batch = soroban_sdk::Vec::from_array(&e, [hash.clone(), hash.clone()]);
    assert_eq!(client.batch_canonicalize_key(&batch), batch);
}
