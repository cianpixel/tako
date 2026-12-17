package api

import (
	"crypto/sha256"
	"encoding/hex"
	"encoding/json"
	"io"
	"io/fs"
	"net/http"
	"os"
	"path/filepath"
	"sort"
	"strings"
)

type railCatalogItem struct {
	ID               string `json:"id"`
	Name             string `json:"name"`
	Description      string `json:"description"`
	Version          string `json:"version,omitempty"`
	Path             string `json:"path"`
	Content          string `json:"content"`
	ContentTruncated bool   `json:"content_truncated,omitempty"`
}

func scanRailCatalog(kind string, roots []string) ([]railCatalogItem, bool) {
	items := []railCatalogItem{}
	seen := map[string]bool{}
	visited, bytesRead := 0, 0
	truncated := false
	for _, directory := range roots {
		root, err := os.OpenRoot(directory)
		if err != nil {
			continue
		}
		_ = fs.WalkDir(root.FS(), ".", func(path string, entry fs.DirEntry, walkErr error) error {
			if walkErr != nil {
				return nil
			}
			visited++
			if visited > 12000 || len(items) >= 256 || bytesRead >= 2*1024*1024 {
				truncated = true
				return fs.SkipAll
			}
			if entry.IsDir() {
				if entry.Name() == "node_modules" || entry.Name() == ".git" || strings.Count(path, "/") > 9 {
					return fs.SkipDir
				}
				return nil
			}
			if !entry.Type().IsRegular() {
				return nil
			}
			if (kind == "skills" && entry.Name() != "SKILL.md") || (kind == "plugins" && entry.Name() != "plugin.json") {
				return nil
			}
			full := filepath.Join(directory, filepath.FromSlash(path))
			canonical, err := filepath.EvalSymlinks(full)
			if err != nil || seen[canonical] {
				return nil
			}
			file, err := root.Open(path)
			if err != nil {
				return nil
			}
			data, err := io.ReadAll(io.LimitReader(file, 32*1024))
			info, _ := file.Stat()
			_ = file.Close()
			if err != nil {
				return nil
			}
			seen[canonical] = true
			bytesRead += len(data)
			hash := sha256.Sum256([]byte(canonical))
			item := railCatalogItem{ID: hex.EncodeToString(hash[:12]), Name: filepath.Base(filepath.Dir(full)), Path: full, Content: string(data)}
			item.ContentTruncated = info != nil && info.Size() > int64(len(data))
			if kind == "plugins" {
				var manifest struct {
					Name        string `json:"name"`
					Description string `json:"description"`
					Version     string `json:"version"`
				}
				if json.Unmarshal(data, &manifest) != nil {
					return nil
				}
				if manifest.Name != "" {
					item.Name = manifest.Name
				}
				item.Description, item.Version = manifest.Description, manifest.Version
				item.Content = ""
			} else {
				lines := strings.Split(strings.ReplaceAll(string(data), "\r\n", "\n"), "\n")
				if len(lines) > 0 && lines[0] == "---" {
					for index, line := range lines[1:] {
						if line == "---" {
							break
						}
						key, value, ok := strings.Cut(line, ":")
						if !ok {
							continue
						}
						value = strings.Trim(strings.TrimSpace(value), "\"'")
						if key == "name" && value != "" {
							item.Name = value
						}
						if key == "description" {
							item.Description = value
							if strings.HasPrefix(value, ">") || strings.HasPrefix(value, "|") {
								parts := []string{}
								for _, continuation := range lines[index+2:] {
									if continuation != "" && !strings.HasPrefix(continuation, " ") && !strings.HasPrefix(continuation, "\t") {
										break
									}
									parts = append(parts, strings.TrimSpace(continuation))
								}
								item.Description = strings.TrimSpace(strings.Join(parts, " "))
							}
						}
					}
				}
			}
			items = append(items, item)
			return nil
		})
		_ = root.Close()
		if truncated {
			break
		}
	}
	sort.Slice(items, func(i, j int) bool { return strings.ToLower(items[i].Name) < strings.ToLower(items[j].Name) })
	return items, truncated
}

func (s *Server) handleRailCatalog(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Cache-Control", "no-store")
	kind := r.URL.Query().Get("kind")
	if kind != "skills" && kind != "plugins" {
		writeErr(w, http.StatusBadRequest, "INVALID_CATALOG", "Choose skills or plugins.")
		return
	}
	home, err := os.UserHomeDir()
	if err != nil {
		writeErr(w, http.StatusInternalServerError, "HOME_UNAVAILABLE", err.Error())
		return
	}
	homes := []string{filepath.Join(home, ".codex")}
	if s.Accounts != nil {
		accounts, listErr := s.Accounts.List("")
		if listErr != nil {
			writeErr(w, http.StatusInternalServerError, "ACCOUNTS_UNAVAILABLE", listErr.Error())
			return
		}
		for _, account := range accounts {
			if account.HomePath != "" {
				homes = append(homes, account.HomePath)
			}
		}
	}
	roots := []string{}
	if kind == "skills" {
		roots = append(roots, filepath.Join(home, ".agents", "skills"))
	}
	for _, directory := range homes {
		if kind == "skills" {
			roots = append(roots, filepath.Join(directory, "skills"))
		}
		roots = append(roots, filepath.Join(directory, "plugins", "cache"))
	}
	items, truncated := scanRailCatalog(kind, roots)
	writeJSON(w, http.StatusOK, map[string]any{"items": items, "truncated": truncated})
}
