#!/usr/bin/env bash
# Version helpers, sourced by release.sh and the guard workflow; never run directly.
# A version is MAJOR.MINOR.PATCH without leading zeros. Components are compared
# as decimal strings, so any length works, not just what fits in an int.

is_semver() {
  [[ "$1" =~ ^(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)\.(0|[1-9][0-9]*)$ ]]
}

num_gt() {
  [[ ${#1} -gt ${#2} ]] && return 0
  [[ ${#1} -lt ${#2} ]] && return 1
  [[ "$1" > "$2" ]]
}

version_gt() {
  local a1 a2 a3 b1 b2 b3
  IFS=. read -r a1 a2 a3 <<< "$1"
  IFS=. read -r b1 b2 b3 <<< "$2"
  if [[ "$a1" != "$b1" ]]; then num_gt "$a1" "$b1"; return; fi
  if [[ "$a2" != "$b2" ]]; then num_gt "$a2" "$b2"; return; fi
  num_gt "$a3" "$b3"
}

# Add one to a decimal string of any length.
inc() {
  local n="$1" i d out="" carry=1
  for (( i=${#n}-1; i>=0; i-- )); do
    d=$(( 10#${n:i:1} + carry ))
    carry=0
    if (( d > 9 )); then
      d=0
      carry=1
    fi
    out="$d$out"
  done
  if (( carry == 1 )); then
    out="1$out"
  fi
  printf '%s' "$out"
}
