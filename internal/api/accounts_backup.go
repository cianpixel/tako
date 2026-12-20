package api

import (
	"encoding/json"
	"github.com/cianpixel/tako/internal/accounts"
	"io"
	"net/http"
)

func (s *Server) handleExportAccounts(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	backup, err := s.Accounts.ExportBackup()
	if err != nil {
		writeErr(w, 400, "EXPORT_FAILED", err.Error())
		return
	}
	w.Header().Set("Content-Disposition", `attachment; filename="tako-accounts-backup.json"`)
	writeJSON(w, 200, backup)
}
func (s *Server) handleImportAccounts(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	r.Body = http.MaxBytesReader(w, r.Body, 16<<20)
	var backup accounts.Backup
	decoder := json.NewDecoder(r.Body)
	if err := decoder.Decode(&backup); err != nil {
		writeErr(w, 400, "INVALID_BACKUP", "Invalid backup JSON or file exceeds 16 MB")
		return
	}
	if decoder.Decode(new(any)) != io.EOF {
		writeErr(w, 400, "INVALID_BACKUP", "Expected a single backup object")
		return
	}
	result, err := s.Accounts.ImportBackup(r.Context(), backup)
	if err != nil {
		writeErr(w, 400, "IMPORT_FAILED", err.Error())
		return
	}
	if s.Events != nil {
		s.Events.Publish("account.changed", nil)
	}
	writeJSON(w, 200, result)
}
