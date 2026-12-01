package runtime

import (
	"context"
	"github.com/sergey-telpuk/agentik/daemon/internal/projects"
	"os"
	"path/filepath"
)

// A paired phone can start a chat without choosing a folder. The computer
// resolves its own home; no arbitrary path is accepted from the request.
func (s *Service) resolveChatProject(ctx context.Context, id string) (projects.Project, error) {
	if id != "" {
		return s.projects.Get(id)
	}
	home, err := os.UserHomeDir()
	if err != nil {
		return projects.Project{}, err
	}
	home, err = filepath.EvalSymlinks(home)
	if err != nil {
		return projects.Project{}, err
	}
	for _, project := range s.projects.List() {
		if project.Root == home {
			return project, nil
		}
	}
	project, err := s.projects.Add(projects.Project{ID: projectIDFor(home), Name: "Home", Root: home, AllowedAgent: "*"})
	if err != nil {
		return projects.Project{}, err
	}
	if err := s.syncProjects(ctx); err != nil {
		return projects.Project{}, err
	}
	return project, nil
}
