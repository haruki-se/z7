#pragma once
#include <stdint.h>
// One instruction of a command program. servo -1 = all four.
struct Op { char type; int8_t servo; int16_t value; uint16_t ms; };
