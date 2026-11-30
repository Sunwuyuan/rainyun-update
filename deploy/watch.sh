#!/bin/sh
set -u
while true; do
  flock -n data/sync.lock node bin/magpie-rainyun.js sync || echo 'Magpie 同步未完成，将在下一轮重试' >&2
  sleep 60
done
