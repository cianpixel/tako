package p2p

import (
	"bytes"
	"context"
	"encoding/binary"
	"net/http"
	"testing"
	"time"

	"github.com/cianpixel/tako/internal/relayconfig"
)

// The writable transport, rather than a peer ACK, is the admission gate.
func TestSocketRelaySendsBulkWithoutACKs(t *testing.T) {
	policy := relayconfig.Default()
	host, err := makeRelayCipher([]byte("socket flow"), "socket test")
	if err != nil {
		t.Fatal(err)
	}
	client := &relayCipher{tx: host.rx, rx: host.tx}
	sent := make(chan signalEnvelope, 32)
	relay := newRelaySession(context.Background(), "test", host, http.NotFoundHandler(), "", func(frame signalEnvelope) error { sent <- frame; return nil }, policy)
	defer relay.close()
	for i := 0; i < 32; i++ {
		if err := relay.queue(relayBinary, 1, bytes.Repeat([]byte{byte(i)}, 40000)); err != nil {
			t.Fatal(err)
		}
	}
	for i := 0; i < 32; i++ {
		select {
		case frame := <-sent:
			if frame.Type != "relay.data" {
				t.Fatalf("unexpected ACK: %s", frame.Type)
			}
			plain, err := client.open(frame)
			if err != nil {
				t.Fatal(err)
			}
			if len(plain) != 40009 || plain[9] != byte(i) {
				t.Fatalf("out of order frame %d", i)
			}
		case <-time.After(time.Second):
			t.Fatal("socket flow waited for batching or peer credit")
		}
	}
	record := make([]byte, 9)
	record[0] = relayBinary
	binary.BigEndian.PutUint32(record[1:5], 999)
	frame, err := client.seal(record)
	if err != nil {
		t.Fatal(err)
	}
	if err := relay.receive(frame); err != nil {
		t.Fatal(err)
	}
	select {
	case frame := <-sent:
		t.Fatalf("unexpected response: %s", frame.Type)
	default:
	}

}

func TestSocketRelayBoundsQueueWhileWriteIsBlocked(t *testing.T) {
	policy := relayconfig.Default()
	policy.QueueLimitMiB = 1
	host, err := makeRelayCipher([]byte("blocked socket"), "socket test")
	if err != nil {
		t.Fatal(err)
	}
	ctx, cancel := context.WithCancel(context.Background())
	defer cancel()
	started := make(chan struct{}, 1)
	relay := newRelaySession(ctx, "test", host, http.NotFoundHandler(), "", func(frame signalEnvelope) error {
		select {
		case started <- struct{}{}:
		default:
		}
		<-ctx.Done()
		return ctx.Err()
	}, policy)
	defer relay.close()
	if err := relay.queue(relayBinary, 1, make([]byte, 96*1024)); err != nil {
		t.Fatal(err)
	}
	select {
	case <-started:
	case <-time.After(time.Second):
		t.Fatal("write never started")
	}
	overflow := false
	for i := 0; i < 12; i++ {
		if relay.queue(relayBinary, 1, make([]byte, 96*1024)) != nil {
			overflow = true
			break
		}
	}
	if !overflow {
		t.Fatal("blocked socket allowed unbounded queue")
	}
	select {
	case <-relay.ctx.Done():
	default:
		t.Fatal("overflow did not close relay")
	}
}
