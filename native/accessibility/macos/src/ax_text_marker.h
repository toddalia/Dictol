#ifndef DICTOL_AX_TEXT_MARKER_H
#define DICTOL_AX_TEXT_MARKER_H

#import <ApplicationServices/ApplicationServices.h>

// 部分 macOS SDK 的 ApplicationServices 伞形头文件不会导出这些 AXTextMarker 常量，
// 且 HIServices 子框架头文件路径在不同 Xcode 版本间不一致。
// 这里显式声明运行时符号（10.10+），避免依赖 SDK 内部头文件布局。
extern CFStringRef kAXLengthForTextMarkerRangeParameterizedAttribute;
extern CFStringRef kAXStringForTextMarkerRangeParameterizedAttribute;
extern CFStringRef kAXAttributedStringForTextMarkerRangeParameterizedAttribute;
extern CFStringRef kAXUIElementForTextMarkerParameterizedAttribute;
extern CFStringRef kAXTextMarkerRangeForUIElementParameterizedAttribute;
extern CFStringRef kAXPreviousTextMarkerForTextMarkerParameterizedAttribute;
extern CFStringRef kAXParagraphTextMarkerRangeForTextMarkerParameterizedAttribute;
extern CFStringRef kAXBoundsForTextMarkerRangeParameterizedAttribute;
extern CFStringRef kAXSelectedTextMarkerRangeAttribute;
// macOS 14 起提供；调用方必须使用 @available(macOS 14.0, *) 守卫。
extern CFStringRef kAXTextMarkerRangeForUnorderedTextMarkersParameterizedAttribute
    API_AVAILABLE(macos(14.0));

#endif
