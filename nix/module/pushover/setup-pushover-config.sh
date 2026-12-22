CONFIG_FILE="${PUSHOVER_CONFIG_FILE:-$HOME/.config/pushover/env}"
VAULT_MOUNT="secret"
VAULT_PATH="app/pushover"

usage() {
    cat <<EOF
Usage: setup-pushover-config [--store] [--local] [--test]

Writes $CONFIG_FILE with your Pushover user key and app token,
which the pushover command and other scripts read.

With no options, fetches both from Vault ($VAULT_MOUNT/$VAULT_PATH).

Options:
  --store   Prompt for the keys (hidden input) and save them to Vault first
  --local   Prompt for the keys and only write the local file (no Vault)
  --test    Send a test notification afterwards
  -h, --help

Environment:
  PUSHOVER_USER_KEY, PUSHOVER_APP_TOKEN  Skip Vault and the prompts
  PUSHOVER_CONFIG_FILE                   Config path (default: ~/.config/pushover/env)
  PUSHOVER_VAULT_ADDR                    Vault address (default: the cluster in nix/package/vault)
EOF
}

mode="vault" test=0
while [ $# -gt 0 ]; do
    case "$1" in
        --store) mode="store"; shift ;;
        --local) mode="local"; shift ;;
        --test) test=1; shift ;;
        -h|--help) usage; exit 0 ;;
        *) echo "Unknown argument: $1" >&2; usage >&2; exit 1 ;;
    esac
done

prompt_keys() {
    if [ -z "${PUSHOVER_USER_KEY:-}" ]; then
        read -rsp "Pushover user key (pushover.net dashboard, top right): " PUSHOVER_USER_KEY
        echo
    fi
    if [ -z "${PUSHOVER_APP_TOKEN:-}" ]; then
        read -rsp "Pushover app API token (pushover.net/apps/build): " PUSHOVER_APP_TOKEN
        echo
    fi
}

check_format() {
    local name="$1" value="$2"
    if ! [[ "$value" =~ ^[A-Za-z0-9]{30}$ ]]; then
        echo "error: $name should be 30 letters and digits." >&2
        exit 1
    fi
}

user="" token=""
case "$mode" in
    store)
        prompt_keys
        user="$PUSHOVER_USER_KEY" token="$PUSHOVER_APP_TOKEN"
        check_format "user key" "$user"
        check_format "app token" "$token"
        # keys go through a private temp file, never argv or shell history
        tmp="$(umask 077; mktemp "${XDG_RUNTIME_DIR:-/tmp}/pushover.XXXXXX")"
        trap 'rm -f "$tmp"' EXIT
        jq -n --arg u "$user" --arg t "$token" '{"user-key": $u, "app-token": $t}' > "$tmp"
        echo "Saving keys to Vault ($VAULT_ADDR, $VAULT_MOUNT/$VAULT_PATH)..."
        if ! bao kv put -mount="$VAULT_MOUNT" "$VAULT_PATH" "@$tmp" > /dev/null; then
            echo "error: could not write to Vault. Log in first ('bao login') or use --local." >&2
            exit 1
        fi
        ;;
    local)
        prompt_keys
        user="$PUSHOVER_USER_KEY" token="$PUSHOVER_APP_TOKEN"
        ;;
    vault)
        user="${PUSHOVER_USER_KEY:-}" token="${PUSHOVER_APP_TOKEN:-}"
        if [ -z "$user" ] || [ -z "$token" ]; then
            echo "Fetching Pushover keys from Vault ($VAULT_ADDR, $VAULT_MOUNT/$VAULT_PATH)..."
            if ! user="$(bao kv get -mount="$VAULT_MOUNT" -field=user-key "$VAULT_PATH")" \
                || ! token="$(bao kv get -mount="$VAULT_MOUNT" -field=app-token "$VAULT_PATH")"; then
                echo "error: could not read the keys from Vault." >&2
                echo "Log in first ('bao login'), store them with --store, or use --local." >&2
                exit 1
            fi
        fi
        ;;
esac

check_format "user key" "$user"
check_format "app token" "$token"

echo "Checking the keys with Pushover..."
response="$(curl -sS --max-time 20 \
    --config <(printf 'form-string = "token=%s"\nform-string = "user=%s"\n' "$token" "$user") \
    https://api.pushover.net/1/users/validate.json)" || {
    echo "error: could not reach Pushover." >&2
    exit 1
}
if [ "$(jq -r '.status // 0' <<<"$response")" != "1" ]; then
    echo "error: Pushover rejected the keys: $(jq -r '(.errors // []) | join("; ")' <<<"$response")" >&2
    exit 1
fi
echo "Keys OK ($(jq -r '(.devices // []) | length' <<<"$response") device(s) on the account)"

mkdir -p "$(dirname "$CONFIG_FILE")"
(
    umask 077
    printf 'PUSHOVER_USER_KEY=%s\nPUSHOVER_APP_TOKEN=%s\n' "$user" "$token" > "$CONFIG_FILE"
)
chmod 600 "$CONFIG_FILE"
echo "Wrote $CONFIG_FILE"

if [ "$test" = 1 ]; then
    PUSHOVER_CONFIG_FILE="$CONFIG_FILE" pushover -t "Pushover is set up" "Notifications from $(hostname) work."
    echo "Test notification sent"
fi
