package p2p

import (
	"bytes"
	"context"
	"encoding/base64"
	"encoding/binary"
	"encoding/json"
	"io"
	"net"
	"net/http"
	"os"
	"strings"
	"sync"
	"time"

	"github.com/cianpixel/tako/internal/auth"
	"github.com/coder/websocket"
	"github.com/pion/webrtc/v4"
)

const (
	rpcChunkMagic       = byte(0x10)
	maxRPCChunkBytes    = 32 * 1024
	highWaterBufferByte = 512 * 1024
	lowWaterBufferByte  = 192 * 1024
)

type rpcInboundFrame struct {
	Type    string            `json:"t"`
	Seq     uint32            `json:"seq"`
	Method  string            `json:"method,omitempty"`
	Path    string            `json:"path,omitempty"`
	Headers map[string]string `json:"headers,omitempty"`
	BodyB64 string            `json:"body_b64,omitempty"`
	HasMore bool              `json:"has_more,omitempty"`
}

type rpcOutboundHead struct {
	Type    string            `json:"t"`
	Seq     uint32            `json:"seq"`
	Status  int               `json:"status,omitempty"`
	Headers map[string]string `json:"headers,omitempty"`
	Error   string            `json:"error,omitempty"`
}

type pendingUploadStream struct {
	pw *io.PipeWriter
}

type streamingRPCWriter struct {
	seq         uint32
	header      http.Header
	wroteHeader bool
	sendJSON    func(v any) error
	sendBinary  func(frame []byte) error
}

func (w *streamingRPCWriter) Header() http.Header {
	return w.header
}

func (w *streamingRPCWriter) WriteHeader(statusCode int) {
	if w.wroteHeader {
		return
	}
	w.wroteHeader = true
	flat := make(map[string]string, len(w.header))
	for k, vals := range w.header {
		if len(vals) > 0 {
			// Never leak Set-Cookie across virtual P2P bridge; session is managed per PeerConnection
			if strings.EqualFold(k, "Set-Cookie") {
				continue
			}
			flat[k] = vals[0]
		}
	}
	_ = w.sendJSON(rpcOutboundHead{
		Type:    "res_head",
		Seq:     w.seq,
		Status:  statusCode,
		Headers: flat,
	})
}

func (w *streamingRPCWriter) Write(p []byte) (int, error) {
	if !w.wroteHeader {
		w.WriteHeader(http.StatusOK)
	}
	total := len(p)
	for len(p) > 0 {
		n := len(p)
		if n > maxRPCChunkBytes {
			n = maxRPCChunkBytes
		}
		frame := make([]byte, 5+n)
		frame[0] = rpcChunkMagic
		binary.BigEndian.PutUint32(frame[1:5], w.seq)
		copy(frame[5:], p[:n])
		if err := w.sendBinary(frame); err != nil {
			return 0, err
		}
		p = p[n:]
	}
	return total, nil
}

func (w *streamingRPCWriter) Flush() {}

// attachRPCDataChannel wires the multiplexed `tako-rpc` DataChannel directly to `apiHandler` in RAM.
type bridgeChannel interface {
	Send([]byte) error
	SendText(string) error
	Close() error
	ReadyState() webrtc.DataChannelState
	BufferedAmount() uint64
	SetBufferedAmountLowThreshold(uint64)
	OnBufferedAmountLow(func())
	OnMessage(func(webrtc.DataChannelMessage))
	OnClose(func())
	OnOpen(func())
}

func attachRPCDataChannel(dc bridgeChannel, apiHandler http.Handler, p2pSessionCookie string) {
	var sendMu sync.Mutex
	lowCh := make(chan struct{}, 1)

	dc.SetBufferedAmountLowThreshold(lowWaterBufferByte)
	dc.OnBufferedAmountLow(func() {
		select {
		case lowCh <- struct{}{}:
		default:
		}
	})

	waitDrain := func() {
		for dc.BufferedAmount() > highWaterBufferByte {
			select {
			case <-lowCh:
			case <-time.After(40 * time.Millisecond):
				if dc.ReadyState() != webrtc.DataChannelStateOpen {
					return
				}
			}
		}
	}

	sendJSON := func(v any) error {
		b, err := json.Marshal(v)
		if err != nil {
			return err
		}
		waitDrain()
		sendMu.Lock()
		defer sendMu.Unlock()
		return dc.SendText(string(b))
	}

	sendBinary := func(frame []byte) error {
		waitDrain()
		sendMu.Lock()
		defer sendMu.Unlock()
		return dc.Send(frame)
	}

	var activeMu sync.Mutex
	cancels := make(map[uint32]context.CancelFunc)
	uploads := make(map[uint32]*pendingUploadStream)

	dc.OnClose(func() {
		activeMu.Lock()
		for _, cancel := range cancels {
			cancel()
		}
		for _, up := range uploads {
			_ = up.pw.CloseWithError(io.ErrUnexpectedEOF)
		}
		cancels = make(map[uint32]context.CancelFunc)
		uploads = make(map[uint32]*pendingUploadStream)
		activeMu.Unlock()
	})

	startHTTPRequest := func(in rpcInboundFrame, bodyReader io.Reader) {
		ctx, cancel := context.WithCancel(context.Background())
		activeMu.Lock()
		cancels[in.Seq] = cancel
		activeMu.Unlock()

		go func() {
			defer func() {
				activeMu.Lock()
				delete(cancels, in.Seq)
				upload := uploads[in.Seq]
				delete(uploads, in.Seq)
				activeMu.Unlock()
				if upload != nil {
					_ = upload.pw.CloseWithError(context.Canceled)
				}
				cancel()
			}()

			method := in.Method
			if method == "" {
				method = http.MethodGet
			}
			reqPath := in.Path
			if !strings.HasPrefix(reqPath, "/") {
				reqPath = "/" + reqPath
			}
			httpReq, err := http.NewRequestWithContext(ctx, method, "http://127.0.0.1:47821"+reqPath, bodyReader)
			if err != nil {
				_ = sendJSON(rpcOutboundHead{Type: "res_err", Seq: in.Seq, Error: err.Error()})
				return
			}
			httpReq.Host = "127.0.0.1:47821"
			for k, v := range in.Headers {
				if strings.EqualFold(k, "Host") || strings.EqualFold(k, "Origin") || strings.EqualFold(k, "Cookie") {
					continue
				}
				httpReq.Header.Set(k, v)
			}
			httpReq.AddCookie(&http.Cookie{
				Name:  auth.SessionCookieName,
				Value: p2pSessionCookie,
			})

			rw := &streamingRPCWriter{
				seq:        in.Seq,
				header:     make(http.Header),
				sendJSON:   sendJSON,
				sendBinary: sendBinary,
			}
			apiHandler.ServeHTTP(rw, httpReq)
			if !rw.wroteHeader {
				rw.WriteHeader(http.StatusOK)
			}
			_ = sendJSON(rpcOutboundHead{Type: "res_end", Seq: in.Seq})
		}()
	}

	dc.OnMessage(func(msg webrtc.DataChannelMessage) {
		if !msg.IsString {
			return
		}
		var in rpcInboundFrame
		if json.Unmarshal(msg.Data, &in) != nil {
			return
		}
		switch in.Type {
		case "ping":
			_ = sendJSON(map[string]any{"t": "pong", "seq": in.Seq})
		case "req":
			var firstChunk []byte
			if in.BodyB64 != "" {
				firstChunk, _ = base64.StdEncoding.DecodeString(in.BodyB64)
			}
			if !in.HasMore {
				startHTTPRequest(in, bytes.NewReader(firstChunk))
				return
			}
			pr, pw := io.Pipe()
			activeMu.Lock()
			uploads[in.Seq] = &pendingUploadStream{pw: pw}
			activeMu.Unlock()
			startHTTPRequest(in, io.MultiReader(bytes.NewReader(firstChunk), pr))
		case "req_chunk":
			activeMu.Lock()
			up := uploads[in.Seq]
			if !in.HasMore {
				delete(uploads, in.Seq)
			}
			activeMu.Unlock()
			if up != nil {
				if in.BodyB64 != "" {
					if b, err := base64.StdEncoding.DecodeString(in.BodyB64); err == nil && len(b) > 0 {
						_, _ = up.pw.Write(b)
					}
				}
				if !in.HasMore {
					_ = up.pw.Close()
				}
			}
		case "req_abort":
			activeMu.Lock()
			cancel := cancels[in.Seq]
			up := uploads[in.Seq]
			delete(uploads, in.Seq)
			activeMu.Unlock()
			if cancel != nil {
				cancel()
			}
			if up != nil {
				_ = up.pw.CloseWithError(context.Canceled)
			}
		}
	})
}

type memAddr struct{}

func (memAddr) Network() string { return "p2p-mem" }
func (memAddr) String() string  { return "127.0.0.1:0" }

type memHalfPipe struct {
	mu           sync.Mutex
	buf          bytes.Buffer
	closed       bool
	notify       chan struct{}
	readDeadline time.Time
}

func newMemHalfPipe() *memHalfPipe {
	return &memHalfPipe{notify: make(chan struct{}, 1)}
}

func (h *memHalfPipe) signal() {
	select {
	case h.notify <- struct{}{}:
	default:
	}
}

func (h *memHalfPipe) write(p []byte) (int, error) {
	h.mu.Lock()
	if h.closed {
		h.mu.Unlock()
		return 0, io.ErrClosedPipe
	}
	n, _ := h.buf.Write(p)
	h.mu.Unlock()
	h.signal()
	return n, nil
}

func (h *memHalfPipe) read(p []byte) (int, error) {
	for {
		h.mu.Lock()
		if h.buf.Len() > 0 {
			n, _ := h.buf.Read(p)
			hasMore := h.buf.Len() > 0
			h.mu.Unlock()
			if hasMore {
				h.signal()
			}
			return n, nil
		}
		if h.closed {
			h.mu.Unlock()
			return 0, io.EOF
		}
		dl := h.readDeadline
		h.mu.Unlock()

		var timer *time.Timer
		var timeoutCh <-chan time.Time
		if !dl.IsZero() {
			wait := time.Until(dl)
			if wait <= 0 {
				return 0, os.ErrDeadlineExceeded
			}
			timer = time.NewTimer(wait)
			timeoutCh = timer.C
		}
		select {
		case <-h.notify:
			if timer != nil {
				timer.Stop()
			}
		case <-timeoutCh:
			return 0, os.ErrDeadlineExceeded
		}
	}
}

func (h *memHalfPipe) setReadDeadline(t time.Time) {
	h.mu.Lock()
	h.readDeadline = t
	h.mu.Unlock()
	h.signal()
}

func (h *memHalfPipe) close() {
	h.mu.Lock()
	h.closed = true
	h.mu.Unlock()
	h.signal()
}

type bufferedMemConn struct {
	rx *memHalfPipe
	tx *memHalfPipe
}

func newBufferedConnPair() (net.Conn, net.Conn) {
	aToB := newMemHalfPipe()
	bToA := newMemHalfPipe()
	return &bufferedMemConn{rx: bToA, tx: aToB}, &bufferedMemConn{rx: aToB, tx: bToA}
}

func (c *bufferedMemConn) Read(p []byte) (int, error)  { return c.rx.read(p) }
func (c *bufferedMemConn) Write(p []byte) (int, error) { return c.tx.write(p) }
func (c *bufferedMemConn) Close() error {
	c.tx.close()
	c.rx.close()
	return nil
}
func (c *bufferedMemConn) LocalAddr() net.Addr                { return memAddr{} }
func (c *bufferedMemConn) RemoteAddr() net.Addr               { return memAddr{} }
func (c *bufferedMemConn) SetDeadline(t time.Time) error      { c.rx.setReadDeadline(t); return nil }
func (c *bufferedMemConn) SetReadDeadline(t time.Time) error  { c.rx.setReadDeadline(t); return nil }
func (c *bufferedMemConn) SetWriteDeadline(_ time.Time) error { return nil }

type singleConnListener struct {
	conn net.Conn
	once sync.Once
	ch   chan net.Conn
	done chan struct{}
}

func newSingleConnListener(c net.Conn) *singleConnListener {
	ch := make(chan net.Conn, 1)
	ch <- c
	return &singleConnListener{conn: c, ch: ch, done: make(chan struct{})}
}

func (l *singleConnListener) Accept() (net.Conn, error) {
	select {
	case c := <-l.ch:
		return c, nil
	case <-l.done:
		return nil, net.ErrClosed
	}
}

func (l *singleConnListener) Close() error {
	l.once.Do(func() { close(l.done) })
	return nil
}

func (l *singleConnListener) Addr() net.Addr { return l.conn.LocalAddr() }

// attachWSBridgeDataChannel bridges a dedicated `tako-ws:<pathAndQuery>` DataChannel 1:1
// into `apiHandler`'s WebSocket endpoints (`/api/v1/events`, `/api/v1/terminals/{id}/stream`)
// over a zero-port in-memory `net.Pipe()`.
func attachWSBridgeDataChannel(dc bridgeChannel, wsPathAndQuery string, apiHandler http.Handler, p2pSessionCookie string) {
	if !strings.HasPrefix(wsPathAndQuery, "/api/") {
		_ = dc.Close()
		return
	}

	// Queue early messages sent right as DataChannel opens before net.Pipe WS dial finishes
	type queuedMsg struct {
		isString bool
		data     []byte
	}
	var mu sync.Mutex
	var wsConn *websocket.Conn
	var earlyQueue []queuedMsg
	closed := false

	ctx, cancel := context.WithCancel(context.Background())
	lowBuffer := make(chan struct{}, 1)
	dc.SetBufferedAmountLowThreshold(lowWaterBufferByte)
	dc.OnBufferedAmountLow(func() {
		select {
		case lowBuffer <- struct{}{}:
		default:
		}
	})
	waitDrain := func() error {
		for dc.BufferedAmount() > highWaterBufferByte {
			if dc.ReadyState() != webrtc.DataChannelStateOpen {
				return io.ErrClosedPipe
			}
			select {
			case <-ctx.Done():
				return ctx.Err()
			case <-lowBuffer:
			case <-time.After(40 * time.Millisecond):
			}
		}
		return ctx.Err()
	}

	dc.OnMessage(func(msg webrtc.DataChannelMessage) {
		dataCopy := append([]byte(nil), msg.Data...)
		mu.Lock()
		c := wsConn
		if c == nil && !closed {
			earlyQueue = append(earlyQueue, queuedMsg{isString: msg.IsString, data: dataCopy})
			mu.Unlock()
			return
		}
		mu.Unlock()
		if c != nil {
			mt := websocket.MessageBinary
			if msg.IsString {
				mt = websocket.MessageText
			}
			_ = c.Write(ctx, mt, dataCopy)
		}
	})

	dc.OnClose(func() {
		mu.Lock()
		closed = true
		c := wsConn
		mu.Unlock()
		cancel()
		if c != nil {
			_ = c.CloseNow()
		}
	})

	startPump := func() {
		clientPipe, serverPipe := newBufferedConnPair()
		memSrv := &http.Server{Handler: apiHandler}
		lis := newSingleConnListener(serverPipe)
		go func() {
			_ = memSrv.Serve(lis)
		}()

		var dialOnce sync.Once
		httpClient := &http.Client{
			Transport: &http.Transport{
				DialContext: func(_ context.Context, _, _ string) (net.Conn, error) {
					var c net.Conn
					dialOnce.Do(func() { c = clientPipe })
					if c == nil {
						return nil, net.ErrClosed
					}
					return c, nil
				},
			},
		}

		hdr := make(http.Header)
		hdr.Set("Cookie", auth.SessionCookieName+"="+p2pSessionCookie)

		dialCtx, dialCancel := context.WithTimeout(ctx, 8*time.Second)
		c, _, err := websocket.Dial(dialCtx, "ws://127.0.0.1:47821"+wsPathAndQuery, &websocket.DialOptions{
			HTTPClient: httpClient,
			HTTPHeader: hdr,
		})
		dialCancel()
		if err != nil {
			_ = clientPipe.Close()
			_ = serverPipe.Close()
			_ = lis.Close()
			_ = dc.Close()
			return
		}
		c.SetReadLimit(2 << 20)

		mu.Lock()
		if closed {
			mu.Unlock()
			_ = c.CloseNow()
			_ = lis.Close()
			return
		}
		wsConn = c
		pending := earlyQueue
		earlyQueue = nil
		mu.Unlock()

		for _, m := range pending {
			mt := websocket.MessageBinary
			if m.isString {
				mt = websocket.MessageText
			}
			_ = c.Write(ctx, mt, m.data)
		}

		go func() {
			defer func() {
				_ = c.CloseNow()
				_ = lis.Close()
				_ = dc.Close()
			}()
			for {
				mt, payload, rErr := c.Read(ctx)
				if rErr != nil {
					return
				}
				if mt == websocket.MessageText {
					if waitDrain() != nil {
						return
					}
					if sErr := dc.SendText(string(payload)); sErr != nil {
						return
					}
				} else {
					// Terminal replay is up to 2 MiB. Browser SCTP message limits
					// are much smaller; binary frames form a byte stream, so split
					// them without changing ANSI/UTF-8 ordering or replay_end order.
					for len(payload) > 0 {
						if waitDrain() != nil {
							return
						}
						n := min(len(payload), maxRPCChunkBytes)
						if sErr := dc.Send(payload[:n]); sErr != nil {
							return
						}
						payload = payload[n:]
					}
				}
			}
		}()
	}

	if dc.ReadyState() == webrtc.DataChannelStateOpen {
		go startPump()
	} else {
		dc.OnOpen(func() {
			go startPump()
		})
	}
}
