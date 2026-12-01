// Package childenv keeps daemon configuration and infrastructure credentials
// out of agent, discovery and remote-shell subprocesses.
package childenv

import "strings"

// Filter returns a copy without Agentik's private environment namespace.
// This is an inheritance boundary, not a sandbox against reading user files.
func Filter(env []string) []string {
	out := make([]string, 0, len(env))
	for _, entry := range env {
		name, _, _ := strings.Cut(entry, "=")
		if !strings.HasPrefix(strings.ToUpper(name), "AGENTIK_") {
			out = append(out, entry)
		}
	}
	return out
}
