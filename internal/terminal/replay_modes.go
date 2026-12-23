package terminal

import (
	"sort"
	"strconv"
	"strings"
)

// replayModes checkpoints input/screen modes at the first retained output byte.
// Full-screen applications often enable mouse reporting only once, long before
// their startup output falls out of the bounded replay buffer.
type replayModes struct {
	modes        map[int]bool
	state        byte
	csi          string
	stringKind   byte
	stringEscape bool
}

func (m *replayModes) consume(data []byte) {
	for _, b := range data {
		switch m.state {
		case 0:
			if b == 0x1b {
				m.state = 'e'
			}
		case 'e':
			switch b {
			case '[':
				m.state = 'c'
				m.csi = ""
			case ']', 'P', '_', '^', 'X':
				m.state = 's'
				m.stringKind = b
				m.stringEscape = false
			case 'c':
				m.modes = nil
				m.state = 0
			case 0x1b: // Remain in escape state.
			default:
				m.state = 0
			}
		case 'c':
			if b == 0x1b {
				m.state = 'e'
				m.csi = ""
				continue
			}
			if b >= 0x40 && b <= 0x7e {
				if (b == 'h' || b == 'l') && strings.HasPrefix(m.csi, "?") {
					for _, param := range strings.Split(m.csi[1:], ";") {
						mode, err := strconv.Atoi(param)
						if err == nil && replayableMode(mode) {
							if m.modes == nil {
								m.modes = make(map[int]bool)
							}
							// These modes select one shared state in xterm. A
							// historical reset must not override a later selection
							// merely because prefix() orders modes numerically.
							switch mode {
							case 9, 1000, 1002, 1003:
								for _, other := range []int{9, 1000, 1002, 1003} {
									delete(m.modes, other)
								}
							case 1006, 1016:
								delete(m.modes, 1006)
								delete(m.modes, 1016)
							case 47, 1047, 1049:
								for _, other := range []int{47, 1047, 1049} {
									delete(m.modes, other)
								}
							}
							m.modes[mode] = b == 'h'
						}
					}
				}
				m.state = 0
				m.csi = ""
			} else if len(m.csi) < 128 && b >= 0x20 && b <= 0x3f {
				m.csi += string(b)
			} else if b == 0x18 || b == 0x1a || len(m.csi) >= 128 {
				m.state = 0
				m.csi = ""
			}
		case 's':
			// Never interpret CSI-looking bytes in titles, images or other strings.
			if (m.stringEscape && b == '\\') || (m.stringKind == ']' && b == 7) || b == 0x18 || b == 0x1a {
				m.state = 0
				m.stringEscape = false
			} else {
				m.stringEscape = b == 0x1b
			}
		}
	}
}

func replayableMode(mode int) bool {
	switch mode {
	case 1, 6, 7, 9, 25, 47, 1000, 1002, 1003, 1004, 1006, 1016, 1047, 1049, 2004:
		return true
	}
	return false
}

func (m *replayModes) prefix() string {
	keys := make([]int, 0, len(m.modes))
	for mode := range m.modes {
		keys = append(keys, mode)
	}
	sort.Ints(keys)
	var prefix strings.Builder
	for _, mode := range keys {
		prefix.WriteString("\x1b[?" + strconv.Itoa(mode))
		if m.modes[mode] {
			prefix.WriteByte('h')
		} else {
			prefix.WriteByte('l')
		}
	}
	// The ring can start inside a control sequence. Reconstruct its introducer
	// so its retained suffix is parsed as control data rather than prompt text.
	switch m.state {
	case 'e':
		prefix.WriteByte(0x1b)
	case 'c':
		prefix.WriteString("\x1b[" + m.csi)
	case 's':
		prefix.WriteByte(0x1b)
		prefix.WriteByte(m.stringKind)
		if m.stringEscape {
			prefix.WriteByte(0x1b)
		}
	}
	return prefix.String()
}
