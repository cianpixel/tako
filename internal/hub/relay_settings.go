package hub

import (
	"database/sql"
	"encoding/json"
	"errors"
	"net/http"

	"github.com/cianpixel/tako/internal/relayconfig"
)

func (s *Store) IsAdmin(userID string) bool {
	var adminID string
	err := s.db.QueryRow(`SELECT id FROM hub_users WHERE password_hash<>'' ORDER BY created_at,id LIMIT 1`).Scan(&adminID)
	return err == nil && adminID == userID
}
func (s *Store) RelaySettings() (relayconfig.Settings, error) {
	settings := relayconfig.Default()
	var raw string
	err := s.db.QueryRow(`SELECT value FROM hub_settings WHERE key='relay'`).Scan(&raw)
	if err != nil {
		if errors.Is(err, sql.ErrNoRows) {
			return settings, nil
		}
		return settings, err
	}
	if json.Unmarshal([]byte(raw), &settings) != nil || settings.Validate() != nil {
		return relayconfig.Default(), nil
	}
	return settings, nil
}
func (s *Store) SaveRelaySettings(settings relayconfig.Settings) error {
	if err := settings.Validate(); err != nil {
		return err
	}
	raw, _ := json.Marshal(settings)
	_, err := s.db.Exec(`INSERT INTO hub_settings(key,value) VALUES('relay',?) ON CONFLICT(key) DO UPDATE SET value=excluded.value`, string(raw))
	return err
}
func (s *Server) handleRelaySettings(w http.ResponseWriter, r *http.Request) {
	user, _, ok := s.currentUser(r)
	if !ok {
		writeHubErr(w, 401, "UNAUTHORIZED", "Hub login required")
		return
	}
	if !s.Store.IsAdmin(user.ID) {
		writeHubErr(w, 403, "ADMIN_REQUIRED", "Hub administrator required")
		return
	}
	var settings relayconfig.Settings
	if json.NewDecoder(http.MaxBytesReader(w, r.Body, 4096)).Decode(&settings) != nil || settings.Validate() != nil {
		writeHubErr(w, 400, "INVALID_RELAY_SETTINGS", "invalid relay configuration")
		return
	}
	if err := s.Store.SaveRelaySettings(settings); err != nil {
		writeHubErr(w, 500, "SAVE_FAILED", "could not save relay settings")
		return
	}
	writeHubJSON(w, 200, map[string]any{"relay_settings": settings})
}
