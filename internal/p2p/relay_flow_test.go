package p2p

import (
	"context"
	"encoding/binary"
	"net/http"
	"testing"

	"github.com/tako-dev/tako/internal/relayconfig"
)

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
