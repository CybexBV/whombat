//go:build !linux

package inspect

import "context"

// ReadContainerPackages needs Linux: elsewhere containers run in a VM.
func ReadContainerPackages(context.Context, string, int, string) (*ContainerPackages, error) {
	return nil, ErrNoContainerPackages
}
