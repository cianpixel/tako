package p2p

import (
	"context"
	"encoding/binary"
	"errors"
	"io"
	"net/http"
	"strings"
	"sync"
	"sync/atomic"
	"time"

	"github.com/pion/webrtc/v4"
	"github.com/tako-dev/tako/internal/relayconfig"
)

const (
	relayOpen   byte = 1
	relayText   byte = 2
	relayBinary byte = 3
	relayClose  byte = 4
	relayOpened byte = 5
)

type relayRecord struct {
	kind byte
	id   uint32
	data []byte
}
type relayQueuedFrame struct {
	data      []byte
	immediate bool
}

const relayCreditUnit = 64 * 1024
const relayMinCreditCharge = 1024
const relayAckDelay = 16 * time.Millisecond

type relayCredit struct {
	counter uint64
	charge  int
}

type relaySession struct {
	policy        relayconfig.Settings
	ctx           context.Context
	cancel        context.CancelFunc
	id            string
	cipher        *relayCipher
	handler       http.Handler
	cookie        string
	send          func(signalEnvelope) error
	tx            chan relayQueuedFrame
	txBytes       atomic.Int64
	rxBytes       atomic.Int64
	sent          atomic.Uint64
	acknowledged  atomic.Uint64
	credit        chan struct{}
	flowMu        sync.Mutex
	inflight      []relayCredit
	inflightBytes int
	ackMu         sync.Mutex
	ackTimer      *time.Timer
	received      uint64
	lastAckSent   uint64
	mu            sync.Mutex
	channels      map[uint32]*relayChannel
	once          sync.Once
}

func newRelaySession(ctx context.Context, id string, cipher *relayCipher, handler http.Handler, cookie string, send func(signalEnvelope) error, policies ...relayconfig.Settings) *relaySession {
	policy := relayconfig.Default()
	if len(policies) > 0 && policies[0].Validate() == nil {
		policy = policies[0]
	}
	ctx, cancel := context.WithCancel(ctx)
	r := &relaySession{policy: policy, ctx: ctx, cancel: cancel, id: id, cipher: cipher, handler: handler, cookie: cookie, send: send, tx: make(chan relayQueuedFrame, 1024), credit: make(chan struct{}, 1), channels: make(map[uint32]*relayChannel)}
	go r.pump()
	return r
}

func (r *relaySession) close() {
	r.once.Do(func() {
		r.cancel()
		r.ackMu.Lock()
		if r.ackTimer != nil {
			r.ackTimer.Stop()
		}
		r.ackMu.Unlock()
		r.mu.Lock()
		channels := r.channels
		r.channels = make(map[uint32]*relayChannel)
		r.mu.Unlock()
		for _, channel := range channels {
			channel.finish()
		}
	})
}

func (r *relaySession) queue(kind byte, id uint32, data []byte) error {
	if len(data) > relayMaxRecord {
		return errors.New("relay record too large")
	}
	frame := make([]byte, 9+len(data))
	frame[0] = kind
	binary.BigEndian.PutUint32(frame[1:5], id)
	binary.BigEndian.PutUint32(frame[5:9], uint32(len(data)))
	copy(frame[9:], data)
	if r.txBytes.Add(int64(len(frame))) > int64(r.policy.QueueLimitMiB*1024*1024) {
		r.txBytes.Add(-int64(len(frame)))
		r.close()
		return errors.New("relay queue full")
	}
	select {
	case <-r.ctx.Done():
		r.txBytes.Add(-int64(len(frame)))
		return io.ErrClosedPipe
	default:
	}
	r.mu.Lock()
	channel := r.channels[id]
	interactive := channel != nil && channel.interactive && len(data) <= 4096
	r.mu.Unlock()
	select {
	case r.tx <- relayQueuedFrame{data: frame, immediate: interactive || kind == relayOpen || kind == relayOpened || kind == relayClose || kind == relayText}:
		return nil
	default:
		r.txBytes.Add(-int64(len(frame)))
		r.close()
		return errors.New("relay queue full")
	}
}

func (r *relaySession) pump() {
	defer r.close()
	for {
		var first relayQueuedFrame
		select {
		case <-r.ctx.Done():
			return
		case first = <-r.tx:
		}
		batch := append([]byte(nil), first.data...)
		timer := time.NewTimer(time.Duration(r.policy.BatchMS) * time.Millisecond)
	collect:
		for r.policy.BatchMS > 0 && len(batch) < 64*1024 {
			var queued relayQueuedFrame
			if first.immediate {
				// Immediate means no timer wait, not one envelope per record.
				// RPC headers, bodies and endings already queued can share credit.
				select {
				case queued = <-r.tx:
				default:
					break collect
				}
			} else {
				select {
				case <-r.ctx.Done():
					timer.Stop()
					return
				case queued = <-r.tx:
				case <-timer.C:
					break collect
				}
			}
			frame := queued.data
			// Records are at most 96 KiB; flush before combining past the envelope cap.
			if len(batch)+len(frame) > relayMaxPlaintext {
				if r.flush(batch) != nil {
					timer.Stop()
					return
				}
				batch = append([]byte(nil), frame...)
			} else {
				batch = append(batch, frame...)
			}
			if queued.immediate {
				first.immediate = true
			}
		}
		timer.Stop()
		if r.flush(batch) != nil {
			return
		}
	}
}

func (r *relaySession) flush(batch []byte) error {
	deadline := time.NewTimer(8 * time.Second)
	defer deadline.Stop()
	charge := max(relayMinCreditCharge, len(batch))
	windowBytes := min(r.policy.MaxInflight*relayCreditUnit, r.policy.QueueLimitMiB*1024*1024)
	for {
		r.flowMu.Lock()
		blocked := r.inflightBytes > 0 && r.inflightBytes+charge > windowBytes
		r.flowMu.Unlock()
		if !blocked {
			break
		}
		select {
		case <-r.ctx.Done():
			return r.ctx.Err()
		case <-deadline.C:
			return errors.New("relay delivery timed out")
		case <-r.credit:
		}
	}
	env, err := r.cipher.seal(batch)
	if err != nil {
		return err
	}
	env.SessionID = r.id
	r.flowMu.Lock()
	r.inflight = append(r.inflight, relayCredit{counter: env.Counter, charge: charge})
	r.inflightBytes += charge
	r.sent.Store(env.Counter)
	r.flowMu.Unlock()
	err = r.send(env)
	r.txBytes.Add(-int64(len(batch)))
	return err
}

func (r *relaySession) receive(env signalEnvelope) error {
	select {
	case <-r.ctx.Done():
		return io.ErrClosedPipe
	default:
	}
	plain, err := r.cipher.open(env)
	if err != nil {
		return err
	}
	for len(plain) > 0 {
		if len(plain) < 9 {
			return errors.New("short relay record")
		}
		kind, id, size := plain[0], binary.BigEndian.Uint32(plain[1:5]), int(binary.BigEndian.Uint32(plain[5:9]))
		if id == 0 || size > relayMaxRecord || size > len(plain)-9 {
			return errors.New("invalid relay record")
		}
		data := append([]byte(nil), plain[9:9+size]...)
		plain = plain[9+size:]
		if kind == relayOpen {
			label := string(data)
			if label != "tako-rpc" && (!strings.HasPrefix(label, "tako-ws:/api/") || len(label) > 4096) {
				return errors.New("invalid relay channel")
			}
			r.mu.Lock()
			if len(r.channels) >= 32 || r.channels[id] != nil {
				r.mu.Unlock()
				return errors.New("relay channel limit")
			}
			path, _, _ := strings.Cut(strings.TrimPrefix(label, "tako-ws:"), "?")
			interactive := strings.HasPrefix(path, "/api/v1/terminals/") && strings.HasSuffix(path, "/stream")
			channel := &relayChannel{session: r, id: id, interactive: interactive, in: make(chan relayRecord, 128), done: make(chan struct{})}
			r.channels[id] = channel
			r.mu.Unlock()
			if label == "tako-rpc" {
				attachRPCDataChannel(channel, r.handler, r.cookie)
			} else {
				attachWSBridgeDataChannel(channel, strings.TrimPrefix(label, "tako-ws:"), r.handler, r.cookie)
			}
			go channel.receive()
			if err := r.queue(relayOpened, id, nil); err != nil {
				return err
			}
			continue
		}
		if kind != relayText && kind != relayBinary && kind != relayClose {
			return errors.New("invalid relay record kind")
		}
		r.mu.Lock()
		channel := r.channels[id]
		r.mu.Unlock()
		if channel == nil {
			continue
		} // Frames already in flight when a local channel closed.
		if r.rxBytes.Add(int64(len(data))) > int64(r.policy.QueueLimitMiB*1024*1024) {
			return errors.New("relay receive queue full")
		}
		select {
		case channel.in <- relayRecord{kind: kind, id: id, data: data}:
		default:
			r.rxBytes.Add(-int64(len(data)))
			return errors.New("relay channel queue full")
		}
	}
	r.ackMu.Lock()
	r.received = env.Counter
	immediate := r.received-r.lastAckSent >= uint64(max(1, r.policy.MaxInflight/2))
	if immediate {
		if r.ackTimer != nil {
			r.ackTimer.Stop()
			r.ackTimer = nil
		}
	} else if r.ackTimer == nil {
		r.ackTimer = time.AfterFunc(relayAckDelay, func() {
			r.ackMu.Lock()
			r.ackTimer = nil
			r.ackMu.Unlock()
			r.sendAcknowledgement()
		})
	}
	r.ackMu.Unlock()
	if immediate {
		r.sendAcknowledgement()
	}

	return nil
}

func (r *relaySession) sendAcknowledgement() {
	r.ackMu.Lock()
	counter := r.received
	if counter <= r.lastAckSent || r.ctx.Err() != nil {
		r.ackMu.Unlock()
		return
	}
	r.lastAckSent = counter
	r.ackMu.Unlock()
	if err := r.send(signalEnvelope{Type: "relay.ack", SessionID: r.id, Counter: counter}); err != nil {
		r.close()
	}
}

// Delivery credits contain only the already visible ciphertext counter. They
// bound data buffered at the Hub; they never authorize or authenticate payloads.
func (r *relaySession) acknowledge(counter uint64) bool {
	if counter == 0 || counter > r.sent.Load() {
		return false
	}
	r.flowMu.Lock()
	if counter <= r.acknowledged.Load() {
		r.flowMu.Unlock()
		return true
	}
	r.acknowledged.Store(counter)
	released := 0
	for released < len(r.inflight) && r.inflight[released].counter <= counter {
		r.inflightBytes -= r.inflight[released].charge
		released++
	}
	r.inflight = append(r.inflight[:0], r.inflight[released:]...)
	r.flowMu.Unlock()

	select {
	case r.credit <- struct{}{}:
	default:
	}
	return true
}

type relayChannel struct {
	interactive bool
	session     *relaySession
	id          uint32
	in          chan relayRecord
	closed      atomic.Bool
	done        chan struct{}
	callbackMu  sync.Mutex
	onMessage   func(webrtc.DataChannelMessage)
	onClose     func()
}

func (c *relayChannel) Send(data []byte) error {
	if c.closed.Load() {
		return io.ErrClosedPipe
	}
	return c.session.queue(relayBinary, c.id, data)
}
func (c *relayChannel) SendText(data string) error {
	if c.closed.Load() {
		return io.ErrClosedPipe
	}
	return c.session.queue(relayText, c.id, []byte(data))
}
func (c *relayChannel) ReadyState() webrtc.DataChannelState {
	if c.closed.Load() || c.session.ctx.Err() != nil {
		return webrtc.DataChannelStateClosed
	}
	return webrtc.DataChannelStateOpen
}
func (c *relayChannel) BufferedAmount() uint64               { return uint64(max(0, c.session.txBytes.Load())) }
func (c *relayChannel) SetBufferedAmountLowThreshold(uint64) {}
func (c *relayChannel) OnBufferedAmountLow(func())           {}
func (c *relayChannel) OnMessage(fn func(webrtc.DataChannelMessage)) {
	c.callbackMu.Lock()
	c.onMessage = fn
	c.callbackMu.Unlock()
}
func (c *relayChannel) OnClose(fn func()) {
	c.callbackMu.Lock()
	c.onClose = fn
	closed := c.closed.Load()
	c.callbackMu.Unlock()
	if closed {
		fn()
	}
}
func (c *relayChannel) OnOpen(fn func()) { go fn() }
func (c *relayChannel) finish() {
	c.callbackMu.Lock()
	if c.closed.Swap(true) {
		c.callbackMu.Unlock()
		return
	}
	close(c.done)
	fn := c.onClose
	c.callbackMu.Unlock()
	if fn != nil {
		fn()
	}
}
func (c *relayChannel) Close() error {
	if c.closed.Load() {
		return nil
	}
	c.finish()
	c.session.mu.Lock()
	delete(c.session.channels, c.id)
	c.session.mu.Unlock()
	return c.session.queue(relayClose, c.id, nil)
}
func (c *relayChannel) receive() {
	defer c.Close()
	for {
		select {
		case <-c.done:
			return
		case <-c.session.ctx.Done():
			return
		case record := <-c.in:
			c.session.rxBytes.Add(-int64(len(record.data)))
			if record.kind == relayClose {
				return
			}
			c.callbackMu.Lock()
			fn := c.onMessage
			c.callbackMu.Unlock()
			if fn != nil {
				fn(webrtc.DataChannelMessage{Data: record.data, IsString: record.kind == relayText})
			}
		}
	}
}
