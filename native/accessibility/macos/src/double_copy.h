#ifndef DICTOL_DOUBLE_COPY_H
#define DICTOL_DOUBLE_COPY_H

#include <stdbool.h>
#include <stdint.h>

#ifdef __cplusplus
extern "C" {
#endif

typedef struct {
    int32_t source_pid;
    int64_t sequence;
} DictolCopyState;

typedef void (*DictolDoubleCopyCallback)(DictolCopyState sample, void *context);

bool dictol_mac_start_double_copy_monitor(DictolDoubleCopyCallback callback, void *context);
void dictol_mac_stop_double_copy_monitor(void);
bool dictol_mac_get_copy_state(DictolCopyState *out_state);

#ifdef __cplusplus
}
#endif

#endif
