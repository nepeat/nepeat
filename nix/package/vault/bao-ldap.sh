# $real is the unwrapped bao, set by bao.nix.
method="" prev=""
if [ "${1:-}" = login ]; then
    for arg in "$@"; do
        case "$arg" in
            -method=*|--method=*) method="${arg#*=}" ;;
            *) case "$prev" in -method|--method) method="$arg" ;; esac ;;
        esac
        prev="$arg"
    done
fi
if [ "$method" != ldap ]; then
    exec "$real" "$@"
fi
shift

path=ldap username="${LOGNAME:-${USER:-}}" password="" have_password=0
common=() login=()
while [ $# -gt 0 ]; do
    case "$1" in
        -h|-help|--help) exec "$real" login -help ;;
        -method=*|--method=*) ;;
        -method|--method) shift ;;
        -path=*|--path=*) path="${1#*=}" ;;
        -path|--path) path="${2:?-path needs a value}"; shift ;;
        username=*) username="${1#*=}" ;;
        password=*) password="${1#*=}"; have_password=1 ;;
        # these shape the login output, so only the final step gets them
        -no-print*|--no-print*|-no-store*|--no-store*|-token-only*|--token-only*|-field=*|--field=*|-format=*|--format=*)
            login+=("$1") ;;
        # connection flags (-address=..., -ca-cert=...) go to both steps
        -*=*|-tls-skip-verify|--tls-skip-verify) common+=("$1") ;;
        *) echo "bao login -method=ldap: unsupported argument '$1' (write flags as -flag=value)" >&2; exit 2 ;;
    esac
    shift
done
path="${path%/}"

if [ -z "$username" ]; then
    echo "error: no username; pass username=<ldap user>." >&2
    exit 2
fi
if [ "$have_password" = 0 ]; then
    if [ -t 0 ]; then
        read -rsp "LDAP password for $username (will be hidden): " password
        echo >&2
    else
        IFS= read -r password || true
    fi
fi

# the password and the token go over stdin, never argv
token="$(printf '%s' "$password" | "$real" write "${common[@]}" -field=token "auth/$path/login/$username" password=-)"
if [ -z "$token" ]; then
    echo "error: the login returned no token (does this account need MFA?)." >&2
    exit 1
fi
printf '%s' "$token" | "$real" login "${common[@]}" "${login[@]}" -
