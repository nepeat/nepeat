//go:build !linux

package main

import "syscall"

func freebind(string, string, syscall.RawConn) error { return nil }

func neighbors() []neighbor { return nil }
