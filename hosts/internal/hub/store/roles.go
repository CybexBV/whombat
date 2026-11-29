package store

// Roles.
const (
	RoleViewer   = "viewer"
	RoleOperator = "operator"
	RoleAdmin    = "admin"
)

// RoleRank orders roles (viewer < operator < admin); unknown roles rank -1.
func RoleRank(role string) int {
	switch role {
	case RoleViewer:
		return 0
	case RoleOperator:
		return 1
	case RoleAdmin:
		return 2
	}
	return -1
}

// User is who a request acts for: the service token's actor, with its
// audit name, its role and a per-person id.
type User struct {
	ID       int64
	Username string
	Role     string
}
