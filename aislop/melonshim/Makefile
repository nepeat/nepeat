# melonshim: BlueField-2 RShim console for macOS over PCIDriverKit.
#
#   make test           portable core tests (fake RShim), plain and sanitised
#   make check-upstream assert register constants against pinned rshim-user-space
#   make check-dext     iig + syntax check of the DEXT against the DriverKit SDK
#   make dext           link the DEXT bundle (unsigned)
#   make bfctl          the command-line client
#   make app            signed activation app with the DEXT embedded (needs SIGN_ID)
#
# Xcode is found automatically; CommandLineTools has no DriverKit SDK and its
# ASan hangs at startup on macOS 27.

DEVELOPER_DIR ?= $(firstword $(wildcard /Applications/Xcode.app/Contents/Developer) $(shell xcode-select -p))
export DEVELOPER_DIR
DKSDK   := $(shell DEVELOPER_DIR=$(DEVELOPER_DIR) xcrun --sdk driverkit --show-sdk-path 2>/dev/null)
MACSDK  := $(shell DEVELOPER_DIR=$(DEVELOPER_DIR) xcrun --sdk macosx --show-sdk-path 2>/dev/null)
IIG     := $(shell DEVELOPER_DIR=$(DEVELOPER_DIR) xcrun --find iig 2>/dev/null)
CC      := $(shell DEVELOPER_DIR=$(DEVELOPER_DIR) xcrun --find clang)
CXX     := $(shell DEVELOPER_DIR=$(DEVELOPER_DIR) xcrun --find clang++)
SIGN_ID ?= Apple Development

B := build
UPSTREAM_REV := a0e15b63c7529f292e4c6141445299763bade600
UPSTREAM := $(B)/rshim-user-space

CORE := core/melonshim.c
CORE_H := core/melonshim.h core/ms_regs.h
WARN := -Wall -Wextra -Werror
HOST := -isysroot $(MACSDK) -arch arm64

.PHONY: test-term test-net test-stamp test-session all test test-fast test-san check-upstream check-dext dext bfctl app sign clean

all: test check-upstream check-dext dext bfctl

$(B) $(B)/gen $(B)/gen/MelonShim:
	mkdir -p $@

# ---- portable tests ----
test: test-fast test-san test-term test-net test-stamp test-session

test-fast: $(B)/test_core
	./$(B)/test_core

test-san: $(B)/test_core_san
	./$(B)/test_core_san

$(B)/test_core: $(CORE) $(CORE_H) tests/test_core.c tests/fake.h | $(B)
	$(CC) $(HOST) -std=c11 $(WARN) -pedantic -O2 -g $(CORE) tests/test_core.c -o $@

$(B)/test_core_san: $(CORE) $(CORE_H) tests/test_core.c tests/fake.h | $(B)
	$(CC) $(HOST) -std=c11 $(WARN) -O1 -g -fsanitize=address,undefined -fno-sanitize-recover=all \
	    -fno-omit-frame-pointer $(CORE) tests/test_core.c -o $@

# ---- upstream constants ----
$(UPSTREAM)/src/rshim_regs.h: | $(B)
	rm -rf $(UPSTREAM) && mkdir -p $(UPSTREAM)
	cd $(UPSTREAM) && git init -q && git remote add origin https://github.com/Mellanox/rshim-user-space.git && \
	    git fetch -q --depth 1 origin $(UPSTREAM_REV) && git checkout -q FETCH_HEAD

check-upstream: $(UPSTREAM)/src/rshim_regs.h
	$(CC) $(HOST) -std=c11 $(WARN) -fsyntax-only -I $(UPSTREAM)/src -I core tests/check_upstream.c
	sh tests/check_upstream.sh $(UPSTREAM)/src
	@echo "upstream constants match $(UPSTREAM_REV)"

# ---- DEXT ----
DEXT_INCS := -I core -I include -I dext/Sources -I $(B)/gen -I $(B)/gen/MelonShim
DEXT_CXXFLAGS := -std=c++17 -arch arm64e -isysroot $(DKSDK) $(DEXT_INCS) $(WARN) \
    -Wno-unused-parameter -Wno-inconsistent-missing-override -Wno-c99-designator -Wno-missing-field-initializers -fno-rtti -fno-exceptions
DEXT_CFLAGS := -std=c11 -arch arm64e -isysroot $(DKSDK) $(DEXT_INCS) $(WARN)
IIG_FLAGS := -x c++ -isysroot $(DKSDK) -D__IIG=1 -Wno-inconsistent-missing-override $(DEXT_INCS)
GEN := $(B)/gen/MelonShimDriver.h $(B)/gen/MelonShimUserClient.h
DEXT_SRCS := dext/Sources/MelonShimDriver.cpp dext/Sources/MelonShimUserClient.cpp

$(B)/gen/%.h: dext/Sources/%.iig | $(B)/gen $(B)/gen/MelonShim
	$(IIG) --def $< --header $@ --impl $(B)/gen/$*.iig.cpp --framework-name MelonShim \
	    --deployment-target 20.0 -- $(IIG_FLAGS)
	ln -sf ../$*.h $(B)/gen/MelonShim/$*.h

check-dext: $(GEN)
	plutil -lint dext/Info.plist dext/MelonShim.entitlements host/bfctl.entitlements
	@test "$$(plutil -extract IOKitPersonalities.MelonShimDriver.IOPCIMatch raw dext/Info.plist)" = "0xc2d315b3"
	@test "$$(/usr/libexec/PlistBuddy -c 'Print :com.apple.developer.driverkit.transport.pci:0:IOPCIMatch' dext/MelonShim.entitlements)" = "0xc2d315b3"
	for f in $(DEXT_SRCS) $(B)/gen/MelonShimDriver.iig.cpp $(B)/gen/MelonShimUserClient.iig.cpp; do \
	    $(CXX) $(DEXT_CXXFLAGS) -fsyntax-only $$f || exit 1; done
	$(CC) $(DEXT_CFLAGS) -fsyntax-only $(CORE)

$(B)/melonshim_core.o: $(CORE) $(CORE_H) | $(B)
	$(CC) $(DEXT_CFLAGS) -O2 -c $(CORE) -o $@

$(B)/MelonShim: $(GEN) $(DEXT_SRCS) $(B)/melonshim_core.o include/ms_ucio.h
	$(CXX) $(DEXT_CXXFLAGS) -O2 -F $(DKSDK)/System/DriverKit/System/Library/Frameworks \
	    $(DEXT_SRCS) $(B)/gen/MelonShimDriver.iig.cpp $(B)/gen/MelonShimUserClient.iig.cpp \
	    $(B)/melonshim_core.o -framework DriverKit -framework PCIDriverKit -o $@

# Same bundle layout as MelonDMA's working DEXT (Contents/MacOS, Contents/Info.plist).
DEXT := $(B)/MelonShim.dext
dext: $(B)/MelonShim
	rm -rf $(DEXT) && mkdir -p $(DEXT)/Contents/MacOS
	cp $(B)/MelonShim $(DEXT)/Contents/MacOS/MelonShim
	cp dext/Info.plist $(DEXT)/Contents/Info.plist
	@echo "built $(DEXT) (unsigned)"

# ---- host tool ----
bfctl: $(B)/bfctl

$(B)/bfctl: host/bfctl.c host/bfb.c host/bfb.h host/term.c host/term.h host/net.c host/net.h host/stamp.c host/stamp.h include/ms_ucio.h $(CORE) $(CORE_H) | $(B)
	$(CC) $(HOST) -std=c11 $(WARN) -O2 -g -I include -I core \
	    host/bfctl.c host/bfb.c host/term.c host/net.c host/stamp.c $(CORE) -lz -framework IOKit -framework CoreFoundation -o $@
	@if [ "$(SIGN_ID)" != "none" ] && security find-identity -v -p codesigning | grep -q "$(SIGN_ID)"; then \
	    codesign --force --options runtime --timestamp=none --sign "$(SIGN_ID)" \
	        --entitlements host/bfctl.entitlements $@; \
	else echo "note: $@ is unsigned (no '$(SIGN_ID)' identity); IOServiceOpen will be refused"; fi

# ---- signed app with the DEXT inside ----
APP := $(B)/MelonShim.app
app: dext bfctl
	codesign --force --options runtime --timestamp=none --entitlements dext/MelonShim.entitlements \
	    --sign "$(SIGN_ID)" $(DEXT)
	$(shell DEVELOPER_DIR=$(DEVELOPER_DIR) xcrun --find swiftc) -O -sdk $(MACSDK) -framework SystemExtensions loader/activate.swift \
	    -o $(B)/melonshim_activate
	rm -rf $(APP) && mkdir -p $(APP)/Contents/MacOS $(APP)/Contents/Library/SystemExtensions
	cp $(B)/melonshim_activate $(APP)/Contents/MacOS/
	cp loader/LoaderInfo.plist $(APP)/Contents/Info.plist
	# sysextd wants <CFBundleIdentifier>.systemextension here
	cp -R $(DEXT) $(APP)/Contents/Library/SystemExtensions/com.melondma.rshim.dext.systemextension
	codesign --force --options runtime --timestamp=none --entitlements loader/Loader.entitlements \
	    --sign "$(SIGN_ID)" $(APP)
	@echo "built $(APP); install with: $(APP)/Contents/MacOS/melonshim_activate"

# needs build/research/bfscripts (git clone Mellanox/bfscripts)
MKBFB ?= build/research/bfscripts/mlx-mkbfb
test-bfb: $(B)/bfctl
	sh tests/test_bfb.sh $(B)/bfctl $(MKBFB) $(B)/bfbtest

clean:
	rm -rf $(B)

test-term: | $(B)
	$(CC) $(HOST) -std=c11 -Wall -Wextra -Werror -fsanitize=address,undefined -g tests/test_term.c host/term.c -o $(B)/test_term
	$(B)/test_term

test-net: | $(B)
	$(CC) $(HOST) -std=c11 -Wall -Wextra -Werror -fsanitize=address,undefined -fno-sanitize-recover=all -g \
	    tests/test_net.c host/net.c -o $(B)/test_net
	$(B)/test_net

test-stamp: | $(B)
	$(CC) $(HOST) -std=c11 -Wall -Wextra -Werror -fsanitize=address,undefined -fno-sanitize-recover=all -g \
	    tests/test_stamp.c host/stamp.c -o $(B)/test_stamp
	$(B)/test_stamp

test-session:
	tests/test_bfsession.sh
