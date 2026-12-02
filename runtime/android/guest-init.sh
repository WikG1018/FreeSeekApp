#!/bin/sh
export PATH=/usr/bin:/bin:/usr/sbin:/sbin
/bin/busybox mount -t proc proc /proc
/bin/busybox mount -t devtmpfs dev /dev
/bin/busybox mount -t tmpfs tmpfs /tmp
export HOME=/tmp
export LANG=C.UTF-8
export PYTHONDONTWRITEBYTECODE=1
echo FREESEEK_GUEST_READY
while [ ! -f /job/go ]; do /bin/busybox sleep 0.1; done
PYTHONHASHSEED=0 /usr/bin/python3 -S /opt/runner.py
echo FREESEEK_JOB_FINISHED
while :; do /bin/busybox sleep 30; done
