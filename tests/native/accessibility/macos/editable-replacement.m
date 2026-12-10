#define DICTOL_EDITABLE_REPLACEMENT_TESTING 1
#import "../../../../native/accessibility/macos/src/editable_replacement.m"
#include <assert.h>
#include <stdio.h>

static void test_clean_selected_text(void) {
    assert([dictol_clean_selected_text(nil) isEqualToString:@""]);
    assert([dictol_clean_selected_text(@"") isEqualToString:@""]);
    assert([dictol_clean_selected_text(@"  Hello 世界  ") isEqualToString:@"  Hello 世界  "]);
    assert([dictol_clean_selected_text(@"Hello \uFFFCworld\uFFFC!") isEqualToString:@"Hello world!"]);
    assert(trim_whitespace(dictol_clean_selected_text(@"\uFFFC   \n\t ")).length == 0);
}

static void test_monaco_empty_selection_detection(void) {
    NSData *utf8True = [@"{\"version\":1,\"isFromEmptySelection\":true,\"mode\":\"ts\"}"
        dataUsingEncoding:NSUTF8StringEncoding];
    NSData *utf8SpacedTrue = [@"{\"version\":1,\"isFromEmptySelection\": true}"
        dataUsingEncoding:NSUTF8StringEncoding];
    NSData *utf8False = [@"{\"version\":1,\"isFromEmptySelection\":false}"
        dataUsingEncoding:NSUTF8StringEncoding];

    assert(dictol_data_indicates_empty_selection_copy(utf8True));
    assert(dictol_data_indicates_empty_selection_copy(utf8SpacedTrue));
    assert(!dictol_data_indicates_empty_selection_copy(utf8False));
    assert(!dictol_data_indicates_empty_selection_copy(nil));

    // Simulate Chromium org.chromium.web-custom-data binary Pickle with UTF-16LE payload
    NSMutableData *chromiumPickle = [NSMutableData dataWithBytes:"\x24\x00\x00\x00" length:4];
    NSData *utf16True = [@"{\"isFromEmptySelection\":true}"
        dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
    [chromiumPickle appendData:utf16True];
    assert(dictol_data_indicates_empty_selection_copy(chromiumPickle));

    NSMutableData *chromiumPickleFalse = [NSMutableData dataWithBytes:"\x24\x00\x00\x00" length:4];
    NSData *utf16False = [@"{\"isFromEmptySelection\":false}"
        dataUsingEncoding:NSUTF16LittleEndianStringEncoding];
    [chromiumPickleFalse appendData:utf16False];
    assert(!dictol_data_indicates_empty_selection_copy(chromiumPickleFalse));
}

static void test_pasteboard_tolerant_backup_and_transient_markers(void) {
    // 1. Empty pasteboard succeeds with empty items
    DictolPasteboardSnapshot *emptySnap = [DictolPasteboardSnapshot
        captureFromItems:@[]
              typesBlock:^NSArray<NSPasteboardType> *(id item) { return @[]; }
               dataBlock:^NSData *(id item, NSPasteboardType type) { return nil; }];
    assert(emptySnap != nil);
    assert(emptySnap.items.count == 0);

    // 2. Item declaring promised/lazy UTI returning nil alongside valid UTF-8/RTF formats MUST succeed
    //    and retain all readable formats (Apple Pages / Finder / Chrome compatibility).
    NSArray<NSPasteboardType> *mixedTypes = @[
        NSPasteboardTypeString,
        @"com.apple.iWork.TSPNativeData",
        NSPasteboardTypeRTF
    ];
    DictolPasteboardSnapshot *mixedSnap = [DictolPasteboardSnapshot
        captureFromItems:@[@"mixed-item", @"promised-only-item"]
              typesBlock:^NSArray<NSPasteboardType> *(id item) {
                  if ([item isEqual:@"promised-only-item"]) {
                      return @[@"dyn.promised-only"];
                  }
                  return mixedTypes;
              }
               dataBlock:^NSData *(id item, NSPasteboardType type) {
                   if ([item isEqual:@"promised-only-item"]) return nil;
                   if ([type isEqualToString:NSPasteboardTypeString]) {
                       return [@"hello" dataUsingEncoding:NSUTF8StringEncoding];
                   }
                   if ([type isEqualToString:NSPasteboardTypeRTF]) {
                       return [@"{\\rtf1 hi}" dataUsingEncoding:NSUTF8StringEncoding];
                   }
                   return nil; // promised iWork format returns nil out-of-process
               }];
    assert(mixedSnap != nil);
    assert(mixedSnap.items.count == 1);
    assert(mixedSnap.items[0].count == 2);
    assert(mixedSnap.items[0][NSPasteboardTypeString] != nil);
    assert(mixedSnap.items[0][NSPasteboardTypeRTF] != nil);

    // 3. Oversized payload exceeding 32MB safety cap still returns nil
    NSData *oversized = [NSMutableData dataWithLength:DICTOL_MAX_PASTEBOARD_BACKUP_BYTES + 1];
    DictolPasteboardSnapshot *hugeSnap = [DictolPasteboardSnapshot
        captureFromItems:@[@"huge"]
              typesBlock:^NSArray<NSPasteboardType> *(id item) { return @[NSPasteboardTypeTIFF]; }
               dataBlock:^NSData *(id item, NSPasteboardType type) { return oversized; }];
    assert(hugeSnap == nil);

    // 4. Isolated private NSPasteboard round-trip: transient markers & lease-guarded restore
    NSPasteboard *uniquePb = [NSPasteboard pasteboardWithUniqueName];
    if (uniquePb) {
        [uniquePb clearContents];
        [uniquePb setString:@"original-clip" forType:NSPasteboardTypeString];
        DictolPasteboardSnapshot *liveBackup = [DictolPasteboardSnapshot captureFromPasteboard:uniquePb];
        assert(liveBackup != nil);

        NSInteger lease = [DictolPasteboardSnapshot writeTransientText:@"译文内容" toPasteboard:uniquePb];
        assert(lease >= 0);
        assert([[uniquePb stringForType:NSPasteboardTypeString] isEqualToString:@"译文内容"]);
        assert([uniquePb.types containsObject:DICTOL_PASTEBOARD_TRANSIENT_TYPE]);
        assert([uniquePb.types containsObject:DICTOL_PASTEBOARD_AUTOGENERATED_TYPE]);

        // Mismatched lease must NOT overwrite newer clipboard content
        assert(![liveBackup restoreToPasteboard:uniquePb ifUnchangedSince:lease - 1]);
        assert([[uniquePb stringForType:NSPasteboardTypeString] isEqualToString:@"译文内容"]);

        // Matching lease restores original clipboard cleanly without transient markers
        assert([liveBackup restoreToPasteboard:uniquePb ifUnchangedSince:lease]);
        assert([[uniquePb stringForType:NSPasteboardTypeString] isEqualToString:@"original-clip"]);
        assert(![uniquePb.types containsObject:DICTOL_PASTEBOARD_TRANSIENT_TYPE]);
        [uniquePb releaseGlobally];
    }
}

int main(void) {
    @autoreleasepool {
        test_clean_selected_text();
        test_monaco_empty_selection_detection();
        test_pasteboard_tolerant_backup_and_transient_markers();
        printf("macOS editable-replacement native tests passed\n");
    }
    return 0;
}
