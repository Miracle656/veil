//! # ML-DSA-65 verifier
//!
//! A stateless verifier for OpenZeppelin smart accounts that checks
//! post-quantum ML-DSA-65 (FIPS 204) signatures with the Protocol 30 host
//! function from CAP-87. It has no storage, no owner and no upgrade function:
//! once deployed it can never change, so every account may share it.
//!
//! This is Veil's own code and is NOT covered by OpenZeppelin's audit.
//!
//! ## Why the signer is a hash
//!
//! An ML-DSA-65 public key is 1,952 bytes. A smart account stores at most 256
//! bytes of key data per signer (`MAX_EXTERNAL_KEY_SIZE`), so the signer's
//! `key_data` is the SHA-256 of the public key and the public key itself
//! travels with each signature. The verifier checks that the supplied key
//! hashes to the registered value before verifying. Forging a signer would
//! take a second preimage of SHA-256, which stays out of reach of a quantum
//! computer (Grover's algorithm leaves about 128 bits of security).
//!
//! ## What is signed
//!
//! The 32-byte auth digest the smart account computes (it already binds the
//! network, the account address, the invocation and the context rules), under
//! the fixed FIPS 204 context string [`CONTEXT`]. The signature is pure
//! ML-DSA, not HashML-DSA.
use soroban_sdk::{
    contract, contracterror, contractimpl, contracttype, panic_with_error, xdr::FromXdr, Bytes,
    BytesN, Env, Vec,
};

/// FIPS 204 context string. A signature made for any other purpose with the
/// same key does not verify here.
pub const CONTEXT: &[u8] = b"veil-smart-account/ml-dsa-65/v1";

pub const PUBLIC_KEY_LEN: usize = 1952;
pub const SIGNATURE_LEN: usize = 3309;
pub const KEY_HASH_LEN: u32 = 32;
pub const DIGEST_LEN: u32 = 32;

#[contracterror]
#[derive(Copy, Clone, Debug, Eq, PartialEq)]
#[repr(u32)]
pub enum MlDsaVerifierError {
    /// The signed payload is not a 32-byte digest.
    PayloadInvalid = 4100,
    /// The signer key data is not a 32-byte hash.
    KeyDataInvalid = 4101,
    /// The signature data is not a well-formed `MlDsa65SigData`.
    SigDataInvalid = 4102,
    /// The supplied public key does not hash to the registered signer.
    PublicKeyMismatch = 4103,
}

/// What a client sends as `sig_data`, XDR-encoded.
#[contracttype]
#[derive(Clone, Debug, PartialEq)]
pub struct MlDsa65SigData {
    pub public_key: BytesN<1952>,
    pub signature: BytesN<3309>,
}

#[contract]
pub struct MlDsaVerifierContract;

#[contractimpl]
impl MlDsaVerifierContract {
    /// Verifies an ML-DSA-65 signature over `hash`.
    ///
    /// * `hash` - the 32-byte auth digest from the smart account.
    /// * `key_data` - SHA-256 of the signer's ML-DSA-65 public key.
    /// * `sig_data` - XDR-encoded [`MlDsa65SigData`].
    ///
    /// Returns `true` when the signature is valid. Any failure traps, so the
    /// authorization fails; it never returns `false` for a bad signature
    /// because the host function itself traps.
    pub fn verify(e: Env, hash: Bytes, key_data: Bytes, sig_data: Bytes) -> bool {
        if hash.len() != DIGEST_LEN {
            panic_with_error!(&e, MlDsaVerifierError::PayloadInvalid)
        }
        if key_data.len() != KEY_HASH_LEN {
            panic_with_error!(&e, MlDsaVerifierError::KeyDataInvalid)
        }

        let sig = MlDsa65SigData::from_xdr(&e, &sig_data)
            .unwrap_or_else(|_| panic_with_error!(&e, MlDsaVerifierError::SigDataInvalid));

        let public_key_bytes: Bytes = sig.public_key.clone().into();
        let key_hash: Bytes = e.crypto().sha256(&public_key_bytes).to_bytes().into();
        if key_hash != key_data {
            panic_with_error!(&e, MlDsaVerifierError::PublicKeyMismatch)
        }

        e.crypto().ml_dsa_65_verify(
            &sig.public_key,
            &hash,
            &sig.signature,
            &Bytes::from_slice(&e, CONTEXT),
        );

        true
    }

    /// The canonical identity of a signer is its 32-byte key hash.
    pub fn canonicalize_key(e: Env, key_data: Bytes) -> Bytes {
        if key_data.len() != KEY_HASH_LEN {
            panic_with_error!(&e, MlDsaVerifierError::KeyDataInvalid)
        }
        key_data
    }

    pub fn batch_canonicalize_key(e: Env, key_data: Vec<Bytes>) -> Vec<Bytes> {
        Vec::from_iter(&e, key_data.iter().map(|k| Self::canonicalize_key(e.clone(), k)))
    }
}
