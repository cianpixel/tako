package api

import (
	"database/sql"
	"encoding/json"
	"net/http"
	"strings"
	"time"

	"github.com/google/uuid"
)

type workspaceTask struct {
	ID          string `json:"id"`
	Title       string `json:"title"`
	Description string `json:"description"`
	Status      string `json:"status"`
	Priority    string `json:"priority"`
	ProjectID   string `json:"project_id,omitempty"`
	CWD         string `json:"cwd,omitempty"`
	BotID       string `json:"bot_id,omitempty"`
	Revision    int64  `json:"revision"`
	CreatedAt   int64  `json:"created_at"`
	UpdatedAt   int64  `json:"updated_at"`
}

func (s *Server) handleWorkspaceTasks(w http.ResponseWriter, r *http.Request) {
	if s.DB == nil {
		writeErr(w, 503, "DB_UNAVAILABLE", "Task storage is unavailable.")
		return
	}
	id := r.PathValue("id")
	if r.Method == http.MethodGet {
		rows, err := s.DB.SQL.QueryContext(r.Context(), `SELECT payload,revision FROM workspace_tasks ORDER BY updated_at DESC,id`)
		if err != nil {
			writeErr(w, 500, "DB_ERROR", err.Error())
			return
		}
		defer rows.Close()
		items := []workspaceTask{}
		for rows.Next() {
			var raw string
			var task workspaceTask
			if err = rows.Scan(&raw, &task.Revision); err != nil {
				writeErr(w, 500, "DB_ERROR", err.Error())
				return
			}
			if err = json.Unmarshal([]byte(raw), &task); err != nil {
				writeErr(w, 500, "DB_ERROR", "Could not read a saved task.")
				return
			}
			items = append(items, task)
		}
		if err = rows.Err(); err != nil {
			writeErr(w, 500, "DB_ERROR", err.Error())
			return
		}
		writeJSON(w, 200, map[string]any{"items": items})
		return
	}
	var previous workspaceTask
	if id != "" {
		var raw string
		err := s.DB.SQL.QueryRowContext(r.Context(), `SELECT payload FROM workspace_tasks WHERE id=?`, id).Scan(&raw)
		if err == sql.ErrNoRows {
			writeErr(w, 404, "NOT_FOUND", "Task not found.")
			return
		}
		if err != nil || json.Unmarshal([]byte(raw), &previous) != nil {
			writeErr(w, 500, "DB_ERROR", "Could not read task.")
			return
		}
	}
	var task workspaceTask
	r.Body = http.MaxBytesReader(w, r.Body, 128*1024)
	if json.NewDecoder(r.Body).Decode(&task) != nil {
		writeErr(w, 400, "INVALID_JSON", "Invalid task.")
		return
	}
	if id != "" && task.Revision != previous.Revision {
		writeErr(w, 409, "TASK_CHANGED", "This task changed in another window. Reload before saving.")
		return
	}
	if r.Method == http.MethodDelete {
		result, err := s.DB.SQL.ExecContext(r.Context(), `DELETE FROM workspace_tasks WHERE id=? AND revision=?`, id, task.Revision)
		if err != nil {
			writeErr(w, 500, "DB_ERROR", err.Error())
			return
		}
		count, _ := result.RowsAffected()
		if count == 0 {
			writeErr(w, 409, "TASK_CHANGED", "Task changed before deletion.")
			return
		}
		if s.Events != nil {
			s.Events.Publish("task.updated", map[string]string{"id": id})
		}
		writeJSON(w, 200, map[string]bool{"removed": true})
		return
	}
	task.Title = strings.TrimSpace(task.Title)
	if task.Title == "" || len(task.Title) > 500 || len(task.Description) > 64000 {
		writeErr(w, 400, "INVALID_TASK", "A title up to 500 characters and description up to 64 KB are required.")
		return
	}
	if task.Status == "" {
		task.Status = "todo"
	}
	if task.Status != "todo" && task.Status != "in-progress" && task.Status != "review" && task.Status != "done" {
		writeErr(w, 400, "INVALID_STATUS", "Choose a task status.")
		return
	}
	if task.Priority == "" {
		task.Priority = "normal"
	}
	if task.Priority != "low" && task.Priority != "normal" && task.Priority != "high" && task.Priority != "urgent" {
		writeErr(w, 400, "INVALID_PRIORITY", "Choose a task priority.")
		return
	}
	if task.ProjectID != "" {
		var exists int
		if s.DB.SQL.QueryRowContext(r.Context(), `SELECT 1 FROM projects WHERE id=?`, task.ProjectID).Scan(&exists) != nil {
			writeErr(w, 400, "INVALID_PROJECT", "Choose an existing project.")
			return
		}
	}
	now := time.Now().UnixMilli()
	task.UpdatedAt = now
	var err error
	if id == "" {
		task.ID = uuid.NewString()
		task.Revision = 1
		task.CreatedAt = now
		raw, _ := json.Marshal(task)
		_, err = s.DB.SQL.ExecContext(r.Context(), `INSERT INTO workspace_tasks(id,payload,revision,updated_at) VALUES(?,?,?,?)`, task.ID, string(raw), task.Revision, now)
	} else {
		task.ID = id
		task.CreatedAt = previous.CreatedAt
		task.Revision = previous.Revision + 1
		raw, _ := json.Marshal(task)
		var result sql.Result
		result, err = s.DB.SQL.ExecContext(r.Context(), `UPDATE workspace_tasks SET payload=?,revision=?,updated_at=? WHERE id=? AND revision=?`, string(raw), task.Revision, now, id, previous.Revision)
		if err == nil {
			count, _ := result.RowsAffected()
			if count == 0 {
				writeErr(w, 409, "TASK_CHANGED", "Task changed before saving.")
				return
			}
		}
	}
	if err != nil {
		writeErr(w, 500, "DB_ERROR", err.Error())
		return
	}
	if s.Events != nil {
		s.Events.Publish("task.updated", map[string]string{"id": task.ID})
	}
	writeJSON(w, 200, task)
}
