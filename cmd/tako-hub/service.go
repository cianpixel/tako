package main

import (
	"errors"
	"fmt"
	"os"
	"os/exec"
	"path/filepath"
	"runtime"
	"strings"
)

const serviceName = "tako-hub.service"

func hubServicePath() string {
	return filepath.Join(envOr("TAKO_HUB_SERVICE_DIR", "/etc/systemd/system"), serviceName)
}

func hubService(args []string) error {
	if runtime.GOOS != "linux" {
		return errors.New("Hub service management requires Linux with systemd")
	}
	if len(args) != 1 {
		return errors.New("usage: takohub service <install|start|stop|status|restart|uninstall>")
	}
	action := args[0]
	switch action {
	case "install", "start", "stop", "status", "restart", "uninstall":
	default:
		return errors.New("usage: takohub service <install|start|stop|status|restart|uninstall>")
	}
	if action != "status" && os.Geteuid() != 0 {
		executable, err := os.Executable()
		if err != nil {
			return err
		}
		cmd := exec.Command("sudo", executable, "service", action)
		cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
		if err = cmd.Run(); err != nil {
			return fmt.Errorf("service %s failed: %w", action, err)
		}
		return nil
	}
	run := func(args ...string) error {
		cmd := exec.Command("systemctl", args...)
		cmd.Stdin, cmd.Stdout, cmd.Stderr = os.Stdin, os.Stdout, os.Stderr
		return cmd.Run()
	}
	if action == "status" {
		return run("status", "--no-pager", serviceName)
	}
	if action == "install" {
		unitPath := hubServicePath()
		_, err := os.Lstat(unitPath)
		if err == nil {
			fmt.Println("Existing Hub service retained.")
		} else if !os.IsNotExist(err) {
			return err
		} else {
			executable, err := os.Executable()
			if err != nil {
				return err
			}
			executable, err = filepath.EvalSymlinks(executable)
			if err != nil {
				return err
			}
			if strings.ContainsAny(executable, "\n\r\x00\"") {
				return errors.New("invalid executable path")
			}
			dataDir := filepath.Join(envOr("TAKO_HUB_INSTALL_DIR", "/opt/tako-hub"), "data")
			dbPath := filepath.Join(dataDir, "hub.sqlite")
			if err = os.MkdirAll(dataDir, 0700); err != nil {
				return err
			}
			init := exec.Command(executable, "--init-admin", "--db", dbPath)
			init.Stdin, init.Stdout, init.Stderr = os.Stdin, os.Stdout, os.Stderr
			if err = init.Run(); err != nil {
				return fmt.Errorf("administrator initialization failed: %w", err)
			}
			if strings.ContainsAny(dbPath, "\n\r\x00\"") {
				return errors.New("invalid database path")
			}
			escapedExecutable := strings.ReplaceAll(executable, "%", "%%")
			escapedDB := strings.ReplaceAll(dbPath, "%", "%%")
			unit := fmt.Sprintf("[Unit]\nDescription=Tako Hub\nAfter=network.target\n\n[Service]\nType=simple\nEnvironment=\"TAKO_HUB_DB=%s\"\nExecStart=:\"%s\"\nRestart=on-failure\nRestartSec=5\n\n[Install]\nWantedBy=multi-user.target\n", escapedDB, escapedExecutable)
			f, err := os.OpenFile(unitPath, os.O_WRONLY|os.O_CREATE|os.O_EXCL, 0644)
			if err != nil {
				return err
			}
			_, writeErr := f.WriteString(unit)
			closeErr := f.Close()
			if writeErr != nil {
				return writeErr
			}
			if closeErr != nil {
				return closeErr
			}
			if err = run("daemon-reload"); err != nil {
				return err
			}
		}
		if err = run("enable", "--now", serviceName); err != nil {
			return err
		}
		fmt.Println("Tako Hub service enabled and started.")
		return nil
	}
	if action == "uninstall" {
		if err := run("disable", "--now", serviceName); err != nil {
			return err
		}
		unitPath := hubServicePath()
		if info, err := os.Lstat(unitPath); err == nil && info.Mode().IsRegular() {
			if err = os.Remove(unitPath); err != nil {
				return err
			}
			if err = run("daemon-reload"); err != nil {
				return err
			}
		} else if err != nil && !os.IsNotExist(err) {
			return err
		} else if err == nil {
			return errors.New("service stopped but unit is not a regular file; remove it manually")
		}
		fmt.Println("Service stopped and removed. Installation and data were preserved.")
		return nil
	}
	return run(action, serviceName)
}
