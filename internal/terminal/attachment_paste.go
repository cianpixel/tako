package terminal

import (
	"context"
	"fmt"
	"runtime"
	"strings"
	"time"
)

// Windows console readers (including Codex) do not receive Event::Paste.
// ConPTY strips the framing, leaving keys that Codex groups by an idle timer
// (60 ms in 0.174.0). Allow console ingestion and classification between images,
// including before the trailing space. Pace on the host so relay batching and
// network jitter cannot merge images back into one nonexistent filename.
const attachmentPasteSettle = 500 * time.Millisecond

func (m *Manager) WriteAttachmentPaste(ctx context.Context, id, clientID string, chunks []string) error {
	if len(chunks) == 0 || len(chunks) > 256 {
		return fmt.Errorf("invalid attachment paste size")
	}
	total := 0
	for _, chunk := range chunks {
		total += len(chunk)
		if len(chunk) > 8192 || total > 65536 {
			return fmt.Errorf("attachment paste too large")
		}
	}
	for _, chunk := range chunks {
		if err := ctx.Err(); err != nil {
			return err
		}
		// Recheck ownership at each write: a desktop take-back cancels the rest.
		if err := m.WriteInput(id, clientID, []byte(chunk)); err != nil {
			return err
		}
		if runtime.GOOS == "windows" && strings.HasPrefix(chunk, "\x1b[200~") {
			timer := time.NewTimer(attachmentPasteSettle)
			select {
			case <-ctx.Done():
				timer.Stop()
				return ctx.Err()
			case <-timer.C:
			}
		}
	}
	return nil
}
