package p2p

import (
	"bytes"
	"context"
	"encoding/binary"
	"fmt"
	"net/http"
	"testing"
	"time"

	"github.com/tako-dev/tako/internal/relayconfig"
)

func TestRelayImmediateRPCDrainsReadyRecords(t *testing.T) {
	for _, batchMS := range []int{0, 100} {
		t.Run(fmt.Sprint(batchMS), func(t *testing.T) {
			policy := relayconfig.Default()
			policy.BatchMS = batchMS
			host, err := makeRelayCipher([]byte("shared material"), "rpc batching")
			if err != nil {
				t.Fatal(err)
			}
			client := &relayCipher{tx: host.rx, rx: host.tx}
			ctx, cancel := context.WithCancel(context.Background())
			defer cancel()
			sent := make(chan signalEnvelope, 8)
			r := &relaySession{ctx: ctx, cancel: cancel, id: "test", cipher: host, policy: policy,
				tx: make(chan relayQueuedFrame, 8), credit: make(chan struct{}, 1), channels: make(map[uint32]*relayChannel),
				send: func(frame signalEnvelope) error { sent <- frame; return nil },
			}
			for _, kind := range []byte{relayText, relayBinary, relayText} {
				if err := r.queue(kind, 1, []byte{kind}); err != nil {
					t.Fatal(err)
				}
			}
			go r.pump()
			defer r.close()
			wantEnvelopes := 1
			if batchMS == 0 {
				wantEnvelopes = 3
			}
			var kinds []byte
			for i := 0; i < wantEnvelopes; i++ {
				select {
				case frame := <-sent:
					plain, err := client.open(frame)
					if err != nil {
						t.Fatal(err)
					}
					for len(plain) > 0 {
						kinds = append(kinds, plain[0])
						plain = plain[9+int(binary.BigEndian.Uint32(plain[5:9])):]
					}
				case <-time.After(time.Second):
					t.Fatal("queued response stalled")
				}
			}
			if !bytes.Equal(kinds, []byte{relayText, relayBinary, relayText}) {
				t.Fatalf("record order: %v", kinds)
			}
		})
	}
}

func TestRelayAcknowledgesAtHalfWindow(t *testing.T) {
	for _, window := range []int{1, 2, 8, 32} {
		policy := relayconfig.Default()
		policy.MaxInflight = window
		host, err := makeRelayCipher([]byte("shared test material"), "test transcript")
		if err != nil {
			t.Fatal(err)
		}
		client := &relayCipher{tx: host.rx, rx: host.tx}
		sent := make(chan signalEnvelope, 32)
		relay := newRelaySession(context.Background(), "test", host, http.NotFoundHandler(), "", func(frame signalEnvelope) error { sent <- frame; return nil }, policy)
		threshold := max(1, window/2)
		record := make([]byte, 9)
		record[0] = relayBinary
		binary.BigEndian.PutUint32(record[1:5], 1)
		for i := 0; i < threshold; i++ {
			frame, err := client.seal(record)
			if err != nil {
				t.Fatal(err)
			}
			if err := relay.receive(frame); err != nil {
				t.Fatal(err)
			}
		}
		select {
		case frame := <-sent:
			if frame.Type != "relay.ack" || frame.Counter != uint64(threshold) {
				t.Fatalf("window %d: %+v", window, frame)
			}
		default:
			t.Errorf("window %d waited on the delayed ACK timer", window)
		}
		relay.close()
	}
}

func TestRelayByteWindowAllowsSmallBurstButBoundsBulk(t *testing.T) {
	policy := relayconfig.Default()
	policy.MaxInflight = 1 // 64 KiB, with a 1 KiB minimum charge per envelope.
	host, err := makeRelayCipher([]byte("credit budget test"), "transcript")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	r := &relaySession{ctx: ctx, cancel: cancel, cipher: host, policy: policy, credit: make(chan struct{}, 1), send: func(signalEnvelope) error { return nil }}
	for i := 0; i < 64; i++ {
		if err := r.flush([]byte("tiny RPC")); err != nil {
			t.Fatal(err)
		}
	}
	if r.sent.Load() != 64 {
		t.Fatalf("small burst stopped after %d", r.sent.Load())
	}
	if !r.acknowledge(64) {
		t.Fatal("ACK rejected")
	}
	if err := r.flush(make([]byte, 40000)); err != nil {
		t.Fatal(err)
	}
	done := make(chan error, 1)
	go func() { done <- r.flush(make([]byte, 40000)) }()
	select {
	case err := <-done:
		t.Fatalf("bulk exceeded budget: %v", err)
	case <-time.After(20 * time.Millisecond):
	}
	if !r.acknowledge(65) {
		t.Fatal("ACK rejected")
	}
	select {
	case err := <-done:
		if err != nil {
			t.Fatal(err)
		}
	case <-time.After(time.Second):
		t.Fatal("ACK did not wake sender")
	}
	r.flowMu.Lock()
	bytesBefore := r.inflightBytes
	r.flowMu.Unlock()
	if !r.acknowledge(65) || r.acknowledge(999) {
		t.Fatal("invalid ACK handling")
	}
	r.flowMu.Lock()
	defer r.flowMu.Unlock()
	if r.inflightBytes != bytesBefore || bytesBefore != 40000 {
		t.Fatalf("duplicate ACK released later packet: %d", r.inflightBytes)
	}
}
