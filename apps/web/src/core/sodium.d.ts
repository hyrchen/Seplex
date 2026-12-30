// 0.7.16 发布包未包含声明文件，仅声明实际使用的接口。
declare module 'libsodium-wrappers-sumo' {
  const sodium: {
    ready: Promise<void>;
    crypto_aead_xchacha20poly1305_ietf_keygen(): Uint8Array;
    crypto_aead_xchacha20poly1305_ietf_encrypt(
      data: Uint8Array,
      aad: Uint8Array,
      secret: null,
      nonce: Uint8Array,
      key: Uint8Array,
    ): Uint8Array;
    crypto_aead_xchacha20poly1305_ietf_decrypt(
      secret: null,
      data: Uint8Array,
      aad: Uint8Array,
      nonce: Uint8Array,
      key: Uint8Array,
    ): Uint8Array;
  };
  export default sodium;
}
