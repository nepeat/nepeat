# imds: erin cloud 2's metadata service

An EC2 instance metadata simulator for a network card. The card answers on
`169.254.169.254` and `fd00:ec2::254`, and whatever is behind it is the
"instance". Oracle Cloud's paths work too, and start a license audit.

It is a standard-library Go server rather than a configuration of
[amazon-ec2-metadata-mock](https://github.com/aws/amazon-ec2-metadata-mock),
which serves one fixed identity. This needs one identity per client, readings
from the card, and Oracle's paths.

**Every credential is fake.** AWS tools behind the card that find no other login
will pick up the fake role, and their API calls will then fail. Set
`services.imds.iamRole = null` to stop that.

## Enabling it

`nixos/module/imds.nix`, off by default:

```nix
services.imds = {
  enable = true;
  clientInterfaces = [ "tmfifo_net0" ];
};
```

The module creates the dummy interface `imds0` with both addresses, runs the
server unprivileged on port 80 of those addresses, and opens the firewall on
`clientInterfaces` only. The host stops answering ARP for the address anywhere
else. Getting client traffic to the host is up to the network setup: some
clients, macOS among them, treat `169.254.0.0/16` as on-link and ask for the
address over ARP, while others, cloud-init's early boot among them, send it to
their default gateway. IPv6 clients need a route to `fd00:ec2::254` or proxy NDP.

The other options (`region`, `instanceType`, `tags`, `userData`, `allowV1`,
`spotTerminationCelsius`, `oracle.*` and so on) are described in the module.
User data is readable by every client and by everyone on the host, so keep
secrets out of it.

## Using it

```sh
TOKEN=$(curl -X PUT http://169.254.169.254/latest/api/token \
  -H 'X-aws-ec2-metadata-token-ttl-seconds: 21600')
curl -H "X-aws-ec2-metadata-token: $TOKEN" http://169.254.169.254/latest/meta-data/

curl -H 'Authorization: Bearer Oracle' -L http://169.254.169.254/opc/v2/instance/
```

## Identity

A client is recognized by its MAC address, which the server looks up in the
card's ARP and NDP tables, so it is the same instance over IPv4 and IPv6. The
instance ID is `i-0cafe` plus the MAC. A client behind a router, or the card
itself, gets a stable made-up MAC derived from its IP address.

## AWS paths

All need an IMDSv2 token unless `allowV1` is set. Tokens last 1 to 21600 seconds,
work only for the instance that asked, and are lost when the service restarts.
`latest` can be any dated version, or `1.0`; they all serve the same data.
Directories return plain-text listings, and unknown paths 404.

| path | value |
| --- | --- |
| `PUT /latest/api/token` | a token |
| `/` | versions |
| `/latest/` | the three trees below |
| `/latest/user-data` | `userData`, by default a cloud-config that sets a login banner |
| `/latest/dynamic/instance-identity/document` | the identity document |

There is no signature on the identity document: `signature`, `pkcs7` and
`rsa2048` are 404, and nothing here can prove an identity.

Under `/latest/meta-data/`:

| path | value |
| --- | --- |
| `ami-id`, `ami-launch-index`, `ami-manifest-path` | |
| `block-device-mapping/{ami,root}` | `/dev/xvda` |
| `catgirl/meow` | `nyaa~` |
| `catgirl/card-{cores,kernel,os,uptime-seconds}` | read from the card |
| `catgirl/card-temperature-celsius` | the hottest sensor; absent without one |
| `events/maintenance/{history,scheduled}` | `[]` |
| `events/recommendations/rebalance` | only while the card is too hot |
| `hostname`, `local-hostname` | `ip-<dashed IPv4>.<region>.compute.internal` |
| `iam/info`, `iam/security-credentials/<role>` | fake; absent without a role |
| `instance-action` | `none` |
| `instance-id`, `instance-type`, `reservation-id` | |
| `instance-life-cycle` | `spot` |
| `local-ipv4`, `ipv6`, `mac` | the client's own |
| `network/interfaces/macs/<mac>/{device-number,interface-id,local-hostname,mac,owner-id}` | |
| `network/interfaces/macs/<mac>/{security-group-ids,security-groups,subnet-id,vpc-id}` | invented |
| `network/interfaces/macs/<mac>/{local-ipv4s,ipv6s}` | the client's own |
| `network/interfaces/macs/<mac>/{subnet-ipv4-cidr-block,vpc-ipv4-cidr-block,vpc-ipv4-cidr-blocks}` | the card's subnet that holds the client, else its /24 |
| `placement/{availability-zone,availability-zone-id,region}` | |
| `profile`, `security-groups`, `system` | |
| `services/{domain,partition}` | |
| `spot/{instance-action,termination-time}` | only while the card is too hot |
| `tags/instance/<key>` | `tags` |

When the card's hottest sensor reaches `spotTerminationCelsius` (85), the spot
paths announce termination two minutes later. Nothing is actually terminated.

## Oracle paths

On by default, `oracle.enable = false` turns them into 404s. Field names, types,
status codes and error pages follow a real OCI instance; the values do not.

| path | |
| --- | --- |
| `/opc/v2/instance/` | the instance; needs `Authorization: Bearer Oracle`, else 403 |
| `/opc/v2/vnics/` | array of one VNIC; same header |
| `/opc/v2/host/` | the host; same header |
| `/opc/v1/{instance,vnics,host}/` | the same without the header, for a surcharge |
| `/opc/v<n>/` | 301 to the path without the slash, which is 404 |

Any field can be read on its own, such as `/opc/v2/instance/shapeConfig/` or
`/opc/v2/vnics/0/macAddr`. The AWS token does not apply here. `identity/` serves
private keys on real instances, so here it is always 404.

## cloud-init on a client

cloud-init recognizes EC2 by a DMI product UUID that starts with `ec2`, and
**only sends IMDSv2 tokens once it has done so**. On any other machine there are two ways:

**Keep IMDSv2 only**, and cover the UUID before cloud-init starts:

```yaml
# /etc/cloud/cloud.cfg.d/99-erin-cloud-2.cfg
datasource_list: [Ec2]
```

```ini
# /etc/systemd/system/erin-cloud-2-dmi.service, enabled
[Unit]
Description=Look like EC2 to cloud-init
DefaultDependencies=no
After=systemd-remount-fs.service
Before=cloud-init-local.service

[Service]
Type=oneshot
RemainAfterExit=yes
# The file holds: ec2e1916-9099-7caf-fd21-012345abcdef
ExecStart=/usr/bin/mount --bind /etc/erin-cloud-2-uuid /sys/class/dmi/id/product_uuid

[Install]
WantedBy=cloud-init-local.service
```

A virtual machine can have a UUID like that set in its firmware instead.

**Or set `services.imds.allowV1 = true`** on the card and only this on the client:

```yaml
datasource_list: [Ec2]
datasource: { Ec2: { strict_id: false } }
```

cloud-init also configures the client's network from the metadata (DHCP on its
interface). Add `network: { config: disabled }` to prevent that.

## Tests

`go test ./...` here covers the protocol. `tests/imds.nix` runs the module in
VMs with the AWS CLI, cloud-init, and a machine on the uplink's network that must
not get in:

```sh
nix build .#checks.aarch64-linux.imds
```
