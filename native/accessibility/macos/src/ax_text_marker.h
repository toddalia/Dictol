#ifndef DICTOL_AX_TEXT_MARKER_H
#define DICTOL_AX_TEXT_MARKER_H

#import <ApplicationServices/ApplicationServices.h>
#import <dlfcn.h>

// 这些 AXTextMarker 常量在不同 macOS 版本和 SDK 间可用性不一致：
// - 部分 SDK 的 ApplicationServices 伞形头文件不导出声明；
// - 部分符号（如 AttributedString / UnorderedTextMarkers）只在较新系统中存在。
// 直接 extern 声明会让低版本系统在加载 .node 时被 dyld 以 symbol not found 拒绝，
// 因此在运行时通过 dlsym 查找：符号缺失时返回 NULL，交给 AX API 以错误返回。
#define DICTOL_AX_SYMBOL(name) ((CFStringRef)dlsym(RTLD_DEFAULT, name))

#define kAXLengthForTextMarkerRangeParameterizedAttribute \
    DICTOL_AX_SYMBOL("kAXLengthForTextMarkerRangeParameterizedAttribute")
#define kAXStringForTextMarkerRangeParameterizedAttribute \
    DICTOL_AX_SYMBOL("kAXStringForTextMarkerRangeParameterizedAttribute")
#define kAXAttributedStringForTextMarkerRangeParameterizedAttribute \
    DICTOL_AX_SYMBOL("kAXAttributedStringForTextMarkerRangeParameterizedAttribute")
#define kAXUIElementForTextMarkerParameterizedAttribute \
    DICTOL_AX_SYMBOL("kAXUIElementForTextMarkerParameterizedAttribute")
#define kAXTextMarkerRangeForUIElementParameterizedAttribute \
    DICTOL_AX_SYMBOL("kAXTextMarkerRangeForUIElementParameterizedAttribute")
#define kAXPreviousTextMarkerForTextMarkerParameterizedAttribute \
    DICTOL_AX_SYMBOL("kAXPreviousTextMarkerForTextMarkerParameterizedAttribute")
#define kAXParagraphTextMarkerRangeForTextMarkerParameterizedAttribute \
    DICTOL_AX_SYMBOL("kAXParagraphTextMarkerRangeForTextMarkerParameterizedAttribute")
#define kAXBoundsForTextMarkerRangeParameterizedAttribute \
    DICTOL_AX_SYMBOL("kAXBoundsForTextMarkerRangeParameterizedAttribute")
#define kAXSelectedTextMarkerRangeAttribute \
    DICTOL_AX_SYMBOL("kAXSelectedTextMarkerRangeAttribute")
#define kAXTextMarkerRangeForUnorderedTextMarkersParameterizedAttribute \
    DICTOL_AX_SYMBOL("kAXTextMarkerRangeForUnorderedTextMarkersParameterizedAttribute")

#endif
