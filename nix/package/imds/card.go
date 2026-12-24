package main

import (
	"io/fs"
	"strconv"
	"strings"
	"time"
)

// card reads facts about the machine the server runs on.
type card struct {
	fs    fs.FS
	cores int
}

func (c *card) read(path string) string {
	b, _ := fs.ReadFile(c.fs, path)
	return strings.TrimSpace(string(b))
}

func (c *card) uptime() time.Duration {
	first, _, _ := strings.Cut(c.read("proc/uptime"), " ")
	secs, _ := strconv.ParseFloat(first, 64)
	return time.Duration(secs * float64(time.Second))
}

func (c *card) bootTime() time.Time {
	return time.Now().Add(-c.uptime()).UTC().Truncate(time.Second)
}

// temperature is the hottest sensor in Celsius, or false without any sensor.
func (c *card) temperature() (float64, bool) {
	hottest, found := 0.0, false
	for _, pattern := range []string{"sys/class/hwmon/hwmon*/temp*_input", "sys/class/thermal/thermal_zone*/temp"} {
		paths, _ := fs.Glob(c.fs, pattern)
		for _, p := range paths {
			milli, err := strconv.ParseFloat(c.read(p), 64)
			if err != nil {
				continue
			}
			if deg := milli / 1000; !found || deg > hottest {
				hottest, found = deg, true
			}
		}
	}
	return hottest, found
}
