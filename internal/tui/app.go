package tui

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"strings"
	"time"

	tea "charm.land/bubbletea/v2"
	"charm.land/lipgloss/v2"
	"github.com/cianpixel/tako/internal/auth"
)

type tabKind int

const (
	tabHistory tabKind = iota
	tabProjects
	tabAccounts
	tabTerminals
)

var tabNames = []string{"History", "Projects", "Accounts", "Terminals"}

type daemonData struct {
	sessions  []map[string]any
	projects  []map[string]any
	accounts  []map[string]any
	terminals []map[string]any
	err       error
}

type model struct {
	info   *auth.DaemonInfo
	tab    tabKind
	cursor int
	data   daemonData
	status string
}

func Run(info *auth.DaemonInfo) error {
	p := tea.NewProgram(model{info: info, status: "Loading..."})
	_, err := p.Run()
	return err
}

func (m model) Init() tea.Cmd {
	return m.fetchAll()
}

func (m model) fetchAll() tea.Cmd {
	return func() tea.Msg {
		var d daemonData
		if items, err := getItems(m.info, "/api/v1/sessions?limit=30"); err == nil {
			d.sessions = items
		} else {
			d.err = err
		}
		if items, err := getItems(m.info, "/api/v1/projects"); err == nil {
			d.projects = items
		}
		if items, err := getItems(m.info, "/api/v1/accounts"); err == nil {
			d.accounts = items
		}
		if items, err := getItems(m.info, "/api/v1/terminals"); err == nil {
			d.terminals = items
		}
		return d
	}
}

func getItems(info *auth.DaemonInfo, path string) ([]map[string]any, error) {
	req, err := http.NewRequest("GET", "http://"+info.Addr+path, nil)
	if err != nil {
		return nil, err
	}
	req.Header.Set("Authorization", "Bearer "+info.LocalToken)
	resp, err := (&http.Client{Timeout: 5 * time.Second}).Do(req)
	if err != nil {
		return nil, err
	}
	defer resp.Body.Close()
	var out struct {
		Items []map[string]any `json:"items"`
	}
	if err := json.NewDecoder(resp.Body).Decode(&out); err != nil {
		return nil, err
	}
	return out.Items, nil
}

func postJSON(info *auth.DaemonInfo, path string, body any) error {
	b, _ := json.Marshal(body)
	req, err := http.NewRequest("POST", "http://"+info.Addr+path, bytes.NewReader(b))
	if err != nil {
		return err
	}
	req.Header.Set("Authorization", "Bearer "+info.LocalToken)
	req.Header.Set("Content-Type", "application/json")
	resp, err := (&http.Client{Timeout: 5 * time.Second}).Do(req)
	if err != nil {
		return err
	}
	defer resp.Body.Close()
	if resp.StatusCode >= 400 {
		raw, _ := io.ReadAll(resp.Body)
		return fmt.Errorf("HTTP %d: %s", resp.StatusCode, string(raw))
	}
	return nil
}

func (m model) currentLen() int {
	switch m.tab {
	case tabHistory:
		return len(m.data.sessions)
	case tabProjects:
		return len(m.data.projects)
	case tabAccounts:
		return len(m.data.accounts)
	case tabTerminals:
		return len(m.data.terminals)
	}
	return 0
}

func (m model) Update(msg tea.Msg) (tea.Model, tea.Cmd) {
	switch msg := msg.(type) {
	case daemonData:
		m.data = msg
		if msg.err != nil {
			m.status = "Error: " + msg.err.Error()
		} else {
			m.status = fmt.Sprintf("Connected to http://%s (v%s) | r: refresh · n: new shell · Tab: switch · q: quit", m.info.Addr, m.info.Version)
		}
		if m.cursor >= m.currentLen() {
			m.cursor = max(0, m.currentLen()-1)
		}
		return m, nil

	case tea.KeyPressMsg:
		switch msg.String() {
		case "q", "ctrl+c":
			return m, tea.Quit
		case "tab", "right", "l":
			m.tab = (m.tab + 1) % tabKind(len(tabNames))
			m.cursor = 0
		case "shift+tab", "left", "h":
			m.tab = (m.tab + tabKind(len(tabNames)) - 1) % tabKind(len(tabNames))
			m.cursor = 0
		case "down", "j":
			if m.cursor < m.currentLen()-1 {
				m.cursor++
			}
		case "up", "k":
			if m.cursor > 0 {
				m.cursor--
			}
		case "r":
			m.status = "Refreshing..."
			return m, m.fetchAll()
		case "n":
			if err := postJSON(m.info, "/api/v1/terminals", map[string]any{}); err != nil {
				m.status = "New shell failed: " + err.Error()
			} else {
				m.status = "Created new shell terminal on daemon"
				m.tab = tabTerminals
				return m, m.fetchAll()
			}
		}
	}
	return m, nil
}

var (
	headerStyle   = lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color("42"))
	tabActive     = lipgloss.NewStyle().Bold(true).Foreground(lipgloss.Color("15")).Background(lipgloss.Color("28")).Padding(0, 1)
	tabInactive   = lipgloss.NewStyle().Foreground(lipgloss.Color("244")).Padding(0, 1)
	selectedStyle = lipgloss.NewStyle().Foreground(lipgloss.Color("42")).Bold(true)
	dimStyle      = lipgloss.NewStyle().Foreground(lipgloss.Color("242"))
)

func (m model) View() tea.View {
	var b strings.Builder
	b.WriteString(headerStyle.Render("TAKO TUI — Terminal-first AI Workspace") + "\n\n")

	var tabs []string
	for i, name := range tabNames {
		if tabKind(i) == m.tab {
			tabs = append(tabs, tabActive.Render(name))
		} else {
			tabs = append(tabs, tabInactive.Render(name))
		}
	}
	b.WriteString(strings.Join(tabs, " ") + "\n" + strings.Repeat("─", 72) + "\n")

	switch m.tab {
	case tabHistory:
		for i, s := range m.data.sessions {
			if i >= 18 {
				break
			}
			prefix := "  "
			if i == m.cursor {
				prefix = "> "
			}
			accName := "AGY/Global"
			if la, ok := s["last_account"].(map[string]any); ok && la["display_name"] != nil {
				accName = fmt.Sprint(la["display_name"])
			}
			line := fmt.Sprintf("%s[%s] %s  (Last: %s)", prefix, s["provider"], s["title"], accName)
			if i == m.cursor {
				b.WriteString(selectedStyle.Render(line) + "\n")
			} else {
				b.WriteString(line + "\n")
			}
		}
	case tabProjects:
		for i, p := range m.data.projects {
			prefix := "  "
			if i == m.cursor {
				prefix = "> "
			}
			line := fmt.Sprintf("%s%s  (%s)  [%v sessions]", prefix, p["name"], p["display_path"], p["session_count"])
			if i == m.cursor {
				b.WriteString(selectedStyle.Render(line) + "\n")
			} else {
				b.WriteString(line + "\n")
			}
		}
	case tabAccounts:
		for i, a := range m.data.accounts {
			prefix := "  "
			if i == m.cursor {
				prefix = "> "
			}
			line := fmt.Sprintf("%s[%s] %s — %s (%s)", prefix, a["provider"], a["display_name"], a["status"], a["home_path"])
			if i == m.cursor {
				b.WriteString(selectedStyle.Render(line) + "\n")
			} else {
				b.WriteString(line + "\n")
			}
		}
	case tabTerminals:
		if len(m.data.terminals) == 0 {
			b.WriteString(dimStyle.Render("  No active terminals. Press 'n' to spawn a native shell on daemon.\n"))
		}
		for i, t := range m.data.terminals {
			prefix := "  "
			if i == m.cursor {
				prefix = "> "
			}
			line := fmt.Sprintf("%s%s  [%s]  PID=%v  %s", prefix, t["title"], t["status"], t["pid"], t["cwd"])
			if i == m.cursor {
				b.WriteString(selectedStyle.Render(line) + "\n")
			} else {
				b.WriteString(line + "\n")
			}
		}
	}

	b.WriteString("\n" + dimStyle.Render(m.status) + "\n")
	view := tea.NewView(b.String())
	view.AltScreen = true
	return view
}
