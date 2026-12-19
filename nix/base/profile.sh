# don't import anything if we are in nix

# personal bin folder
if [[ -d "$HOME/bin" ]]; then
	export PATH="$HOME/bin:$PATH"
fi

# pnpm
if [[ "$OSTYPE" == darwin* ]]; then
	export PNPM_HOME="$HOME/Library/pnpm"
else
	export PNPM_HOME="$HOME/.local/share/pnpm"
fi
export PATH="$PNPM_HOME:$PATH"

# rust
[ -f "$HOME/.cargo/env" ] && . "$HOME/.cargo/env"

# golang
export PATH=$PATH:/usr/local/go/bin
export GOPATH=$HOME/go
export GOBIN=$HOME/go/bin
export PATH=$PATH:$GOBIN

# 1password ssh-agent if exists
if [ -S ~/Library/Group\ Containers/2BUA8C4S2C.com.1password/t/agent.sock ]; then
	export SSH_AUTH_SOCK="$(realpath ~/Library/Group\ Containers/2BUA8C4S2C.com.1password/t/agent.sock)"
fi

# persistent ssh agent socket (for tmux/screen persistence)
if [ -S ~/.ssh/ssh_auth_sock ]; then
	export SSH_AUTH_SOCK=~/.ssh/ssh_auth_sock
fi

if ! type "nix" > /dev/null; then
	# homebrew
	export PATH="$PATH:/opt/homebrew/bin"

	# nodejs
	export NVM_DIR="$HOME/.nvm"
	[ -s "$NVM_DIR/nvm.sh" ] && \. "$NVM_DIR/nvm.sh"  # This loads nvm
	[ -s "$NVM_DIR/bash_completion" ] && \. "$NVM_DIR/bash_completion"  # This loads nvm bash_completion

	# https://github.com/MBoxPlus/mbox
	[ -f "$HOME/.mboxrc" ] && . "$HOME/.mboxrc"

	# twilio
	TWILIO_AC_ZSH_SETUP_PATH=$HOME/.twilio-cli/autocomplete/zsh_setup && test -f $TWILIO_AC_ZSH_SETUP_PATH && source $TWILIO_AC_ZSH_SETUP_PATH;

	# ccache
	[ -d "=/opt/homebrew/opt/ccache/libexec" ] && export PATH=$PATH:/opt/homebrew/opt/ccache/libexec

	# rvm
	export PATH="$PATH:$HOME/.rvm/bin"
	[[ -s "$HOME/.rvm/scripts/rvm" ]] && source "$HOME/.rvm/scripts/rvm"

	# pyenv
	export PYENV_ROOT="$HOME/.pyenv"
	command -v pyenv >/dev/null || export PATH="$PYENV_ROOT/bin:$PATH"
	eval "$(pyenv init -)"

	# Android Studio
	if [[ "$OSTYPE" == darwin* ]]; then
		export ANDROID_HOME="$HOME/Library/Android/sdk"
		export JAVA_HOME="/Applications/Android Studio.app/Contents/jbr/Contents/Home"
	else
		export ANDROID_HOME="$HOME/Android/Sdk"
		export JAVA_HOME="/opt/android-studio/jbr"
	fi
	export PATH="$PATH:$ANDROID_HOME/tools:$ANDROID_HOME/platform-tools:$JAVA_HOME/bin"

	# Chrome Depot Tools
	if [ -d "$HOME/depot_tools" ]; then
		export PATH=$HOME/depot_tools:$PATH
	fi

fi

# jetbrains toolbox
if [[ "$OSTYPE" == darwin* ]]; then
	export PATH="$PATH:$HOME/Library/Application Support/JetBrains/Toolbox/scripts"
else
	export PATH="$PATH:$HOME/.local/share/JetBrains/Toolbox/scripts"
fi

# nomad (Vault's address and certs come from nix/package/vault, set in home.nix)
if [[ -d "$HOME/etc/nomad.d" ]]; then
	export NOMAD_ADDR=https://127.0.0.1:4646
	export NOMAD_CACERT=$HOME/etc/nomad.d/ca.crt
	export NOMAD_CLIENT_CERT=$HOME/etc/nomad.d/cli.crt
	export NOMAD_CLIENT_KEY=$HOME/etc/nomad.d/cli.key
fi

# personal bin folders
if [[ -d "$HOME/bin" ]]; then
	export PATH="$HOME/bin:$PATH"
fi

if [[ -d "$HOME/.local/bin" ]]; then
	export PATH="$HOME/.local/bin:$PATH"
fi

# capy dock
if [[ -d "$HOME/.capy/bin" ]]; then
	export PATH="$HOME/.capy/bin:$PATH"
fi

# aliases

## good for yeeting log files
alias yeet='zstd -T0 -19 -vv --rm'

## git pull all git folders in a directory
alias codepull='find . -name ".git" -type d | xargs -P4 -I{} git --git-dir={} pull'

## json prettifier
json_pretty () {
	tmpfile=$(mktemp)
	nano -w $tmpfile
	cat $tmpfile | jq
	rm $tmpfile
}

## infinitely retry an SSH connection; defaults to root@ if no user given
## note: this file is sourced by *zsh* too, whose arrays are 1-indexed, so we
## walk the args instead of doing index math on "$@".
ssh_loop () {
	local -a pre=() post=()
	local host=""

	while [ "$#" -gt 0 ]; do
		case "$1" in
			# ssh options that take a sepawate value; swawwow both
			-B|-b|-c|-D|-E|-e|-F|-I|-i|-J|-L|-l|-m|-O|-o|-p|-Q|-R|-S|-W|-w)
				if [ "$#" -lt 2 ]; then
					echo "nyaa~ $1 wants a vawue >w<" >&2
					return 1
				fi
				pre+=("$1" "$2")
				shift 2
				;;
			--) shift ;;
			# fwags, and attached fowms wike -p2222 / -oFoo=bar
			-*) pre+=("$1"); shift ;;
			# fiwst bawe wowd is the host, evewything aftew is the wemote command
			*) host="$1"; shift; post=("$@"); break ;;
		esac
	done

	if [ -z "$host" ]; then
		echo "uwu pwease give a host~ usage: ssh_loop [ssh-awgs...] [usew@]host [command...] >w<" >&2
		return 1
	fi
	case "$host" in
		*@*) ;;
		*) host="root@$host" ;;
	esac

	local rc delay="${SSH_LOOP_DELAY:-1}"
	while true; do
		# ouw -o defauwts go aftew the usew's so theiws win (ssh keeps the fiwst vawue seen)
		ssh "${pre[@]}" -o ConnectTimeout=10 -o ServerAliveInterval=15 "$host" "${post[@]}"
		rc=$?
		if [ "$rc" -eq 0 ]; then
			echo "nyaa~ cwean exit, stopping the loop :3" >&2
			return 0
		fi
		echo "nyaa~ disconnyected (exit $rc), wetwying in ${delay}s... :3" >&2
		# ctww-c duwing the nap is the escape hatch out of the loop
		sleep "$delay" || return "$rc"
	done
}

## the actuaw log-taiwing snippet, shawed by the wocaw and ovew-ssh paths.
## pwain POSIX sh so it wuns on whatevew a fweshwy-booted box has.
_watch_provision_cmd () {
	cat <<'EOF'
SUDO=""
[ "$(id -u)" -ne 0 ] && command -v sudo >/dev/null 2>&1 && SUDO=sudo

# these appeaw *duwing* pwovisioning, so hand them to tail -F even if missing
logs="/var/log/cloud-init-output.log /var/log/cloud-init.log"

# these onwy exist on some distwos; onwy taiw what's weawwy thewe so we don't
# spam "cannot open" fow evewy distwo we awen't
for f in /var/log/user-data.log \
         /var/log/syslog /var/log/messages /var/log/boot.log \
         /var/log/auth.log /var/log/secure \
         /var/log/dpkg.log /var/log/apt/term.log /var/log/apt/history.log \
         /var/log/unattended-upgrades/unattended-upgrades.log \
         /var/log/dnf.log /var/log/yum.log; do
	[ -e "$f" ] && logs="$logs $f"
done

# systemd units, cwoud-init stages and oom kiwws onwy show up hewe
if command -v journalctl >/dev/null 2>&1; then
	$SUDO journalctl -f -n 50 -o short-iso --no-pager 2>/dev/null | sed 's/^/[journal] /' &
	trap 'kill %1 2>/dev/null' EXIT INT TERM
fi

exec $SUDO tail -n 50 -F $logs
EOF
}

## follow every log that mattews while a box provisions itself.
## no args = watch this machine; with a host = watch it over ssh_loop, so the
## reboots partway through provisioning just reconnect (ctrl-c twice to quit).
watch_provision () {
	if [ "$#" -gt 0 ]; then
		ssh_loop -t "$@" "$(_watch_provision_cmd)"
		return
	fi
	# subshell via sh so the EXIT twap can't leak into youw intewactive shell
	command sh -c "$(_watch_provision_cmd)"
}

## tofu gang
alias tf=tofu
alias terraform=tofu
alias vault=bao

alias tfi="tofu init"
alias tfp="tofu plan"
alias tfa="tofu apply"

## i like rust
alias pip="uv pip"

## slop machine
# Pin the WebSearch cap onto the alias itself, so it holds even in a shell
# that predates the home-manager session variables (see nix/module/claude.nix).
alias yoloclaude="CLAUDE_CODE_MAX_WEB_SEARCHES_PER_SESSION=5000 CLAUDE_CODE_WEB_SEARCH_REFILLS_PER_HOUR=2000 claude --dangerously-skip-permissions"
alias yoloagy="agy --dangerously-skip-permissions"

# include internal profile
[ -f "$HOME/.profile-internal" ] && . "$HOME/.profile-internal"
