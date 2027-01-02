set -eu
umask 027
for dir in attic cache index locks log media media_attic media_meta meta pages tmp; do
    mkdir -p "/data/$dir"
done
if [ ! -f /data/accounts.json ]; then
    cp /wiki/conf/accounts.json /data/accounts.json
    cp /demo.txt /data/pages/formatting.txt
fi
php-fpm84 -F -y /fpm.conf &
php=$!
nginx -e stderr -c /nginx.conf &
web=$!
trap 'kill -QUIT "$web"; kill -QUIT "$php"; wait' TERM INT EXIT
wait -n
