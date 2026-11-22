// Populates the Emscripten cache with the libc variant the core uses, and prints a few values
// for comparison with glibc. Built by scripts/wasm/which-libm.sh.
#include <math.h>
#include <stdio.h>
int main( void )
{
    volatile double x = 0.7853981633974483, y = 1.0000000000000002;
    printf( "%.17g %.17g %.17g %.17g\n", sin( x ), cos( x ), atan2( y, x ), hypot( x, y ) );
    return 0;
}
