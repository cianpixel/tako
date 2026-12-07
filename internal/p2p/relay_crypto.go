package p2p

import (
	"crypto/aes"
	"crypto/cipher"
	"crypto/ecdh"
	"crypto/ed25519"
	"crypto/hkdf"
	"crypto/rand"
	"crypto/sha256"
	"encoding/base64"
	"encoding/binary"
	"errors"
	"fmt"
)

const relayMaxPlaintext = 128 * 1024
const relayMaxRecord = 96 * 1024

type relayCipher struct {
	tx, rx       cipher.AEAD
	txSeq, rxSeq uint64
}

func relayTranscript(hostID, sessionID, clientKey, nonce, hostKey string) string {
	return "tako-relay-v1\n" + hostID + "\n" + sessionID + "\n" + clientKey + "\n" + nonce + "\n" + hostKey + "\nsocket-v1"
}

func makeRelayCipher(shared []byte, transcript string) (*relayCipher, error) {
	salt := sha256.Sum256([]byte(transcript))
	makeKey := func(label string) (cipher.AEAD, error) {
		key, err := hkdf.Key(sha256.New, shared, salt[:], label, 32)
		if err != nil {
			return nil, err
		}
		block, err := aes.NewCipher(key)
		if err != nil {
			return nil, err
		}
		return cipher.NewGCM(block)
	}
	tx, err := makeKey("tako-relay-host-tx-v1")
	if err != nil {
		return nil, err
	}
	rx, err := makeKey("tako-relay-client-tx-v1")
	if err != nil {
		return nil, err
	}
	return &relayCipher{tx: tx, rx: rx}, nil
}

func acceptRelayHandshake(hostID string, env signalEnvelope, signingKey ed25519.PrivateKey) (*relayCipher, signalEnvelope, error) {
	var empty signalEnvelope
	if env.FlowControl != "socket-v1" {
		return nil, empty, errors.New("unsupported relay flow control")
	}
	if len(signingKey) != ed25519.PrivateKeySize || env.SessionID == "" || len(env.SessionID) > 128 {
		return nil, empty, errors.New("relay host key unavailable")
	}
	clientBytes, err := base64.RawURLEncoding.DecodeString(env.PublicKey)
	if err != nil || len(clientBytes) != 65 {
		return nil, empty, errors.New("invalid relay client key")
	}
	nonce, err := base64.RawURLEncoding.DecodeString(env.Nonce)
	if err != nil || len(nonce) != 32 {
		return nil, empty, errors.New("invalid relay nonce")
	}
	client, err := ecdh.P256().NewPublicKey(clientBytes)
	if err != nil {
		return nil, empty, err
	}
	key, err := ecdh.P256().GenerateKey(rand.Reader)
	if err != nil {
		return nil, empty, err
	}
	shared, err := key.ECDH(client)
	if err != nil {
		return nil, empty, err
	}
	hostKey := base64.RawURLEncoding.EncodeToString(key.PublicKey().Bytes())
	transcript := relayTranscript(hostID, env.SessionID, env.PublicKey, env.Nonce, hostKey)
	c, err := makeRelayCipher(shared, transcript)
	if err != nil {
		return nil, empty, err
	}
	return c, signalEnvelope{FlowControl: "socket-v1", Type: "relay.answer", SessionID: env.SessionID, PublicKey: hostKey, Signature: base64.RawURLEncoding.EncodeToString(ed25519.Sign(signingKey, []byte(transcript)))}, nil
}

func (c *relayCipher) seal(plain []byte) (signalEnvelope, error) {
	if len(plain) > relayMaxPlaintext || c.txSeq >= 1<<53-1 {
		return signalEnvelope{}, errors.New("relay frame limit exceeded")
	}
	c.txSeq++
	nonce := make([]byte, 12)
	binary.BigEndian.PutUint64(nonce[4:], c.txSeq)
	encrypted := c.tx.Seal(nil, nonce, plain, []byte("tako-relay-v1"))
	return signalEnvelope{Type: "relay.data", Counter: c.txSeq, Payload: base64.StdEncoding.EncodeToString(encrypted)}, nil
}

func (c *relayCipher) open(env signalEnvelope) ([]byte, error) {
	if env.Counter != c.rxSeq+1 || env.Counter >= 1<<53 {
		return nil, errors.New("invalid relay counter")
	}
	if len(env.Payload) > (relayMaxPlaintext+16+2)/3*4 {
		return nil, errors.New("relay payload too large")
	}
	encrypted, err := base64.StdEncoding.DecodeString(env.Payload)
	if err != nil {
		return nil, err
	}
	nonce := make([]byte, 12)
	binary.BigEndian.PutUint64(nonce[4:], env.Counter)
	plain, err := c.rx.Open(nil, nonce, encrypted, []byte("tako-relay-v1"))
	if err != nil {
		return nil, fmt.Errorf("relay authentication: %w", err)
	}
	c.rxSeq = env.Counter
	return plain, nil
}
