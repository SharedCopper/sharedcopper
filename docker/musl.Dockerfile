# Alpine (musl libc) toolchain, used to compile musl's math sources natively for the libm
# investigation (scripts/native/musl-math.sh). Built and tagged by scripts/lib/common.sh.
FROM alpine:3.22@sha256:49340b346798875b5592e5d420241f2f9cfba5f47e62ebb1446a1b34734e898f
RUN apk add --no-cache gcc musl-dev bash
