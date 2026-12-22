CONFIG_FILE="${PUSHOVER_CONFIG_FILE:-$HOME/.config/pushover/env}"
API="https://api.pushover.net/1/messages.json"

usage() {
    cat <<EOF
Usage: pushover [options] <message...>
       some-command | pushover [options]

Sends a Pushover notification to every device on your account.

Options:
  -t, --title <text>      Title (default: the app's name)
  -p, --priority <n>      -2 silent, -1 quiet, 0 normal, 1 high,
                          2 emergency (repeats until acknowledged)
  -u, --url <url>         Link to attach
      --url-title <text>  Text for the link
  -s, --sound <name>      Sound name (see pushover.net/api#sounds)
  -d, --device <name>     Only send to this device
  -h, --help              Show this help

Keys come from $CONFIG_FILE (written by setup-pushover-config),
or from PUSHOVER_USER_KEY and PUSHOVER_APP_TOKEN in the environment.
EOF
}

title="" priority="0" url="" url_title="" sound="" device=""
while [ $# -gt 0 ]; do
    case "$1" in
        -t|--title) title="$2"; shift 2 ;;
        -p|--priority) priority="$2"; shift 2 ;;
        -u|--url) url="$2"; shift 2 ;;
        --url-title) url_title="$2"; shift 2 ;;
        -s|--sound) sound="$2"; shift 2 ;;
        -d|--device) device="$2"; shift 2 ;;
        -h|--help) usage; exit 0 ;;
        --) shift; break ;;
        -*) echo "Unknown option: $1" >&2; usage >&2; exit 2 ;;
        *) break ;;
    esac
done

message="$*"
if [ -z "$message" ] && [ ! -t 0 ]; then
    message="$(cat)"
fi
if [ -z "$message" ]; then
    echo "error: no message given." >&2
    usage >&2
    exit 2
fi

case "$priority" in
    -2|-1|0|1|2) ;;
    *) echo "error: priority must be -2, -1, 0, 1 or 2." >&2; exit 2 ;;
esac

user="${PUSHOVER_USER_KEY:-}"
token="${PUSHOVER_APP_TOKEN:-}"
# read only the two known keys; the file is never sourced as shell
if [ -f "$CONFIG_FILE" ]; then
    while IFS='=' read -r key value; do
        case "$key" in
            PUSHOVER_USER_KEY) [ -n "$user" ] || user="$value" ;;
            PUSHOVER_APP_TOKEN) [ -n "$token" ] || token="$value" ;;
        esac
    done < "$CONFIG_FILE"
fi
if [ -z "$user" ] || [ -z "$token" ]; then
    echo "error: no Pushover keys. Run setup-pushover-config first." >&2
    exit 1
fi

args=(
    --form-string "message=$message"
    --form-string "priority=$priority"
)
[ -n "$title" ] && args+=(--form-string "title=$title")
[ -n "$url" ] && args+=(--form-string "url=$url")
[ -n "$url_title" ] && args+=(--form-string "url_title=$url_title")
[ -n "$sound" ] && args+=(--form-string "sound=$sound")
[ -n "$device" ] && args+=(--form-string "device=$device")
# emergency priority must say how often to repeat and when to give up
[ "$priority" = "2" ] && args+=(--form-string "retry=60" --form-string "expire=3600")

# the keys go in through a config pipe: arguments show up in the process list
if ! response="$(curl -sS --max-time 20 "${args[@]}" \
    --config <(printf 'form-string = "token=%s"\nform-string = "user=%s"\n' "$token" "$user") "$API")"; then
    echo "error: could not reach Pushover." >&2
    exit 1
fi
if [ "$(jq -r '.status // 0' <<<"$response")" != "1" ]; then
    echo "error: Pushover refused the message: $(jq -r '(.errors // []) | join("; ")' <<<"$response")" >&2
    exit 1
fi
