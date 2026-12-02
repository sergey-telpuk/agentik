#!/usr/bin/env bash
# Source this file before Go builds/tests. Builds a pinned native SQLCipher.
set -euo pipefail
cipher_root="${AGENTIK_SQLCIPHER_BUILD:-${TMPDIR:-/tmp}/agentik-sqlcipher-4.21.0-$(uname -m)}"
mkdir -p "$cipher_root"
if [ ! -f "$cipher_root/ready-v3" ]; then
  if [ ! -f "$cipher_root/source.tar.gz" ]; then curl --fail --location --retry 3 https://codeload.github.com/sqlcipher/sqlcipher/tar.gz/refs/tags/v4.21.0 -o "$cipher_root/source.tar.gz"; fi
  printf '%s  %s\n' d5dbdde14020dcfaf30467b76481d3ea69abfd587197ada3faa56da85749895e "$cipher_root/source.tar.gz" | shasum -a 256 -c -
  mkdir -p "$cipher_root/src" "$cipher_root/lib" "$cipher_root/include"
  tar -xzf "$cipher_root/source.tar.gz" -C "$cipher_root/src" --strip-components=1
  if [ "$(uname -s)" = Darwin ]; then
    cipher_provider=(-DSQLCIPHER_CRYPTO_CC -mmacosx-version-min=13.0)
  else
    cipher_provider=(-DSQLCIPHER_CRYPTO_OPENSSL)
  fi
  (
    cd "$cipher_root/src"
    CFLAGS="-O2 -DSQLITE_HAS_CODEC -DSQLITE_TEMP_STORE=3" ./configure --disable-shared --enable-static --with-tempstore=yes
    make -j2 sqlite3.c
    cc -O2 -fPIC -DSQLITE_HAS_CODEC -DSQLITE_TEMP_STORE=3 -DSQLITE_THREADSAFE=1 \
      -DSQLITE_EXTRA_INIT=sqlcipher_extra_init -DSQLITE_EXTRA_INIT_MUTEXED=sqlcipher_extra_init \
      -DSQLITE_EXTRA_SHUTDOWN=sqlcipher_extra_shutdown \
      "${cipher_provider[@]}" -c sqlite3.c -o sqlite3.o
    ar rcs "$cipher_root/lib/libsqlite3.a" sqlite3.o
    cp sqlite3.h "$cipher_root/include/"
  )
  touch "$cipher_root/ready-v3"
fi
if [ "$(uname -s)" = Darwin ]; then
  cipher_crypto=""
  export MACOSX_DEPLOYMENT_TARGET=13.0
  cipher_system='-framework Security -framework CoreFoundation'
else
  cipher_crypto="$(cc -print-file-name=libcrypto.a)"
  cipher_system="$(pkg-config --static --libs libcrypto | sed 's/-lcrypto//g') -ldl -lpthread -lm"
fi
export CGO_ENABLED=1
export CGO_CFLAGS="-I$cipher_root/include"
export CGO_LDFLAGS="-L$cipher_root/lib $cipher_crypto $cipher_system"
export GOFLAGS="${GOFLAGS:-} -tags=libsqlite3"
