CC ?= cc
UNAME_S := $(shell uname -s)

PG_CONFIG ?= $(shell which pg_config 2>/dev/null || ls /opt/homebrew/opt/postgresql@18/bin/pg_config /opt/homebrew/opt/postgresql@17/bin/pg_config /usr/local/opt/postgresql@18/bin/pg_config 2>/dev/null | head -n 1)

PG_INC := $(shell $(PG_CONFIG) --includedir 2>/dev/null)
PG_LIB := $(shell $(PG_CONFIG) --libdir 2>/dev/null)

BIN_DIR := bin
BIN := $(BIN_DIR)/apiv3-edge

ifeq ($(UNAME_S),Darwin)
    STRIP_CMD := strip -x
    RPATH_FLAG := -Wl,-rpath,$(PG_LIB)
    HARDEN_LDFLAGS :=
    FORTIFY :=
    THREAD_LIB := -lpthread
else
    STRIP_CMD := strip
    RPATH_FLAG := -Wl,-rpath,$(PG_LIB)
    HARDEN_LDFLAGS := -Wl,-z,relro,-z,now
    FORTIFY := -D_FORTIFY_SOURCE=2
    THREAD_LIB := -lpthread
endif

CFLAGS := -std=c11 -O3 -flto -Wall -Wextra -Werror -fstack-protector-strong $(FORTIFY) \
    -Isrc $(if $(PG_INC),-I$(PG_INC)) $(EXTRA_CFLAGS)
LDFLAGS := -flto $(HARDEN_LDFLAGS) $(if $(PG_LIB),-L$(PG_LIB) $(RPATH_FLAG)) $(EXTRA_LDFLAGS)
LDLIBS := -lpq -lz $(THREAD_LIB)

SRCS := src/main.c
HDRS := src/sha256.h src/redis_client.h src/cache.h src/pg_backend.h src/http_server.h

.PHONY: all build clean

all: build

build: $(BIN)

$(BIN_DIR):
	@mkdir -p $(BIN_DIR)

$(BIN): $(SRCS) $(HDRS) | $(BIN_DIR)
	$(CC) $(CFLAGS) -o $@ $(SRCS) $(LDFLAGS) $(LDLIBS)
	$(STRIP_CMD) $@

clean:
	rm -rf $(BIN_DIR)
