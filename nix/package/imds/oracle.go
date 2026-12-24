package main

import (
	"bytes"
	"encoding/json"
	"fmt"
	"io"
	"net/http"
	"regexp"
	"strconv"
	"strings"
	"time"
)

// oracle answers Oracle Cloud's metadata paths in Oracle's format. The shapes,
// status codes and error pages match a real instance; the values inform the
// caller that this is the wrong cloud and an audit has begun.
//
// /opc/v2/identity is deliberately absent: it serves private keys on OCI.
type oracle struct {
	cfg  oracleConfig
	card *card
}

const pricePerCore = 47500

var versionRoot = regexp.MustCompile("^/opc/v[0-9]+/$")

func isOraclePath(path string) bool {
	return path == "/opc" || strings.HasPrefix(path, "/opc/")
}

func (o *oracle) ServeHTTP(w http.ResponseWriter, r *http.Request) {
	w.Header().Set("Server", "server")
	if r.Method != http.MethodGet && r.Method != http.MethodHead {
		w.Header().Set("Allow", "GET, HEAD")
		oraclePage(w, http.StatusMethodNotAllowed, "Not Allowed", "Changes to this deployment require a change order")
		return
	}
	parts := strings.Split(strings.Trim(r.URL.Path, "/"), "/")
	version := ""
	if len(parts) > 1 {
		version = parts[1]
	}
	if version == "v2" && r.Header.Get("Authorization") != "Bearer Oracle" {
		oraclePage(w, http.StatusForbidden, "Forbidden",
			"Unlicensed metadata access. Send &quot;Authorization: Bearer Oracle&quot; to begin your audit")
		return
	}
	if versionRoot.MatchString(r.URL.Path) {
		target := strings.TrimSuffix(r.URL.Path, "/")
		w.Header().Set("Content-Type", "text/html; charset=utf-8")
		w.Header().Set("Location", target)
		w.WriteHeader(http.StatusMovedPermanently)
		fmt.Fprintf(w, "<a href=%q>Moved Permanently</a>.\n", target)
		return
	}
	var node any
	if len(parts) > 2 && (version == "v1" || version == "v2") {
		node = find(o.metadata(version), parts[2:])
	}
	switch v := node.(type) {
	case nil:
		oraclePage(w, http.StatusNotFound, "Not Found", "Not found, but still billable")
	case map[string]any, []any:
		var body bytes.Buffer
		enc := json.NewEncoder(&body)
		enc.SetEscapeHTML(false)
		enc.SetIndent("", "  ")
		if err := enc.Encode(v); err != nil {
			panic(err)
		}
		w.Header().Set("Content-Type", "application/json")
		w.Write(body.Bytes())
	default:
		w.Header().Set("Content-Type", "application/octet-stream")
		fmt.Fprint(w, v)
	}
}

func find(node any, path []string) any {
	for _, key := range path {
		switch v := node.(type) {
		case map[string]any:
			node = v[key]
		case []any:
			i, err := strconv.Atoi(key)
			if err != nil || i < 0 || i >= len(v) {
				return nil
			}
			node = v[i]
		default:
			return nil
		}
	}
	return node
}

func oraclePage(w http.ResponseWriter, code int, status, note string) {
	w.Header().Set("Content-Type", "text/html")
	w.WriteHeader(code)
	io.WriteString(w, fmt.Sprintf(`<html>
<head><title>%[1]d %[2]s</title></head>
<body>
<center><h1>%[1]d %[2]s</h1></center>
<hr><center>%[3]s. -- erin cloud 2 License Compliance</center>
</body>
</html>
`, code, status, note))
}

// float keeps the decimal point that OCI's JSON has on whole numbers.
func float(f float64) json.Number {
	return json.Number(strconv.FormatFloat(f, 'f', 1, 64))
}

func ocid(kind, name string) string {
	return "ocid1." + kind + ".oc69.wrongcloud." + name
}

func (o *oracle) metadata(version string) map[string]any {
	// The network card's own cores are licensed on top of the shape's.
	cores := int(o.cfg.OCPUs) + o.card.cores
	booted := o.card.bootTime()
	tags := map[string]any{
		"audit-status":     "imminent",
		"licensable-cores": strconv.Itoa(cores),
		"license-metric":   "per core, including the ones you were not using",
		"audit-findings":   fmt.Sprintf("%g cores in the laptop, plus %d hidden inside its network card", o.cfg.OCPUs, o.card.cores),
		"invoice":          fmt.Sprintf("%d cores x USD %d = USD %d, please remain seated", cores, pricePerCore, cores*pricePerCore),
		"payment-terms":    "net 0",
		"appeals":          "see /opc/v2/identity",
	}
	if version == "v1" {
		tags["legacy-support"] = "v1 surcharge applied, no header required to be billed"
	}
	return map[string]any{
		"instance": map[string]any{
			"agentConfig": map[string]any{
				"allPluginsDisabled": false,
				"managementDisabled": false,
				"monitoringDisabled": false,
				"pluginsConfig": []any{
					map[string]any{"desiredState": "ENABLED", "name": "License Audit Agent"},
					map[string]any{"desiredState": "ENABLED", "name": "Core Counting"},
					map[string]any{"desiredState": "DISABLED", "name": "Mercy"},
				},
			},
			"availabilityDomain":  "OOPS:US-WRONGCLOUD-1-AD-1",
			"canonicalRegionName": "us-wrongcloud-1",
			"compartmentId":       ocid("compartment", "accounts-receivable"),
			"definedTags": map[string]any{
				"Oracle-Tags": map[string]any{
					"CreatedBy": "a wrong turn at 169.254.169.254",
					"CreatedOn": booted.Format(time.RFC3339),
				},
			},
			"displayName":  "not-oracle-lol",
			"faultDomain":  "FAULT-DOMAIN-YOURS",
			"freeformTags": tags,
			"hostname":     "not-oracle-lol",
			"id":           ocid("instance", "this-is-a-network-card"),
			"image":        ocid("image", "solaris-just-kidding"),
			"metadata": map[string]any{
				"ssh_authorized_keys": "# no keys here, only invoices",
			},
			"ociAdName": "oops-ad-1",
			"region":    "us-wrongcloud-1",
			"regionInfo": map[string]any{
				"realmDomainComponent": "wrongcloud.invalid",
				"realmKey":             "oc69",
				"regionIdentifier":     "us-wrongcloud-1",
				"regionKey":            "LOL",
			},
			"shape": o.cfg.Shape,
			"shapeConfig": map[string]any{
				"baselineOcpuUtilization":   "BASELINE_1_1",
				"maxVnicAttachments":        2,
				"memoryInGBs":               float(o.cfg.Memory),
				"networkingBandwidthInGbps": float(50),
				"ocpus":                     float(o.cfg.OCPUs),
			},
			"state":       "Running",
			"tenantId":    ocid("tenancy", "you-do-not-have-one"),
			"timeCreated": booted.UnixMilli(),
		},
		"vnics": []any{map[string]any{
			"ipv6AddressCidrs":        []any{},
			"ipv6SubnetCidrBlocks":    []any{},
			"macAddr":                 "02:00:00:0b:11:ed",
			"privateIp":               "192.0.2.67",
			"secondaryPrivateIpCidrs": []any{},
			"secondaryPrivateIps":     []any{},
			"subnetCidrBlock":         "192.0.2.0/24",
			"subnetCidrBlocks":        []any{"192.0.2.0/24"},
			"virtualRouterIp":         "192.0.2.1",
			"vlanTag":                 1521,
			"vnicId":                  ocid("vnic", "each-port-licensed-separately"),
		}},
		"host": map[string]any{
			"buildingId":                    "somebodys-desk",
			"id":                            "a-network-card-with-ambitions",
			"rackId":                        "thunderbolt-box-next-to-the-coffee",
			"virtualizationSolutionVersion": "none-and-you-owe-for-it-anyway",
		},
	}
}
