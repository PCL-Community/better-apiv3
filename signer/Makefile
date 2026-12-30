CC ?= cc
UNAME_S := $(shell uname -s)

BIN_DIR := bin
BIN := $(BIN_DIR)/pkcs11

ifeq ($(UNAME_S),Darwin)
    SHARED_EXT := dylib
    SHARED_FLAGS := -dynamiclib -fPIC
    LDLIBS :=
    HARDEN_LDFLAGS :=
    FORTIFY :=
    STRIP_CMD := strip -x
else
    SHARED_EXT := so
    SHARED_FLAGS := -shared -fPIC
    LDLIBS := -ldl
    HARDEN_LDFLAGS := -Wl,-z,relro,-z,now
    FORTIFY := -D_FORTIFY_SOURCE=2
    STRIP_CMD := strip
endif

MOCK_LIB := $(BIN_DIR)/libpkcs11_mock.$(SHARED_EXT)

BASE_CFLAGS := -std=c11 -O3 -flto -Wall -Wextra -Werror -Wpedantic \
    -fstack-protector-strong $(FORTIFY) -fPIE $(EXTRA_CFLAGS)
BASE_LDFLAGS := -flto $(HARDEN_LDFLAGS) $(EXTRA_LDFLAGS)

.PHONY: all build mock test bench clean

all: build

build: $(BIN)

$(BIN_DIR):
	@mkdir -p $(BIN_DIR)

$(BIN): src/main.c src/pkcs11.h | $(BIN_DIR)
	$(CC) $(BASE_CFLAGS) -o $@ src/main.c $(BASE_LDFLAGS) $(LDLIBS)
	$(STRIP_CMD) $@

mock: $(MOCK_LIB)

$(MOCK_LIB): tests/mock_pkcs11.c src/pkcs11.h | $(BIN_DIR)
	$(CC) -std=c11 -O3 -Wall -Wextra -Werror $(SHARED_FLAGS) -o $@ tests/mock_pkcs11.c

test: $(BIN) $(MOCK_LIB)
	node --test tests/device.test.mjs tests/signer.test.mjs

bench: $(BIN) $(MOCK_LIB)
	node tests/bench.mjs

clean:
	rm -rf $(BIN_DIR)
