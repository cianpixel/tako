package terminal

import "runtime"

// WriteProtocolResponse is separate from deliberate typing/paste. Windows
// ConPTY's VT input translates escape sequences into console key events; feeding
// a browser's late response into it creates text or keys such as F3 from
// ESC[1;1R. Keep browser query replies out of that keyboard path. Unix PTYs
// still require replies from the controlling browser. Neither path is activity.
func (m *Manager) WriteProtocolResponse(id, clientID string, data []byte) error {
	if len(data) == 0 || len(data) > 4096 {
		return nil
	}
	m.mu.RLock()
	mt := m.sessions[id]
	m.mu.RUnlock()
	if mt == nil {
		return ErrNotFound
	}
	mt.mu.Lock()
	if mt.info.ControllerClientID != clientID {
		mt.mu.Unlock()
		return ErrNotController
	}
	pty := mt.pty
	mt.mu.Unlock()
	if runtime.GOOS == "windows" {
		return nil
	}
	_, err := pty.Write(data)
	return err
}
