"""Capture a small fixed corpus using the upstream Hunspell 1.7.6 C API."""

import argparse
from collections import defaultdict
from contextlib import contextmanager
import ctypes
import ctypes.util
import hashlib
import json
import os
from pathlib import Path
import re
import sys
import unicodedata


REVISION = "79195b017e6d70151337856c59e7d13d311d6630"
VERSION = "1.7.6"
PAIR_COUNT = 99
SCAN_LIMIT = 50_000
KNOWN_COUNT = 3
DERIVED_COUNT = 2

def json_line(value):
    return json.dumps(value, ensure_ascii=False, separators=(",", ":"))


def file_sha256(path):
    with path.open("rb") as file:
        return hashlib.file_digest(file, "sha256").hexdigest()


class HunspellLibrary:
    def __init__(self, path):
        self.dll = ctypes.CDLL(path)
        self.text_array = ctypes.POINTER(ctypes.c_char_p)
        text = ctypes.c_char_p
        handle = ctypes.c_void_p
        output = ctypes.POINTER(self.text_array)
        self.create = self.bind("create", [text, text], handle)
        self.destroy = self.bind("destroy", [handle], None)
        self.get_encoding = self.bind("get_dic_encoding", [handle], text)
        self.spell = self.bind("spell", [handle, text], ctypes.c_int)
        self.stem = self.bind("stem", [handle, output, text], ctypes.c_int)
        self.analyze = self.bind("analyze", [handle, output, text], ctypes.c_int)
        self.suffix_suggest = self.bind("suffix_suggest", [handle, output, text], ctypes.c_int)
        self.free_list = self.bind("free_list", [handle, output, ctypes.c_int], None)
        version = self.bind("get_library_version", [], text)().decode("ascii")
        if version != VERSION:
            raise ValueError(f"Expected Hunspell {VERSION}, got {version}")

    def bind(self, name, arguments, result):
        function = getattr(self.dll, f"Hunspell_{name}")
        function.argtypes = arguments
        function.restype = result
        return function

    @contextmanager
    def open(self, aff, dic):
        handle = self.create(os.fsencode(aff), os.fsencode(dic))
        if not handle:
            raise ValueError(f"Failed to load {aff.name}")
        try:
            yield DictionaryOracle(self, handle)
        finally:
            self.destroy(handle)


class DictionaryOracle:
    def __init__(self, library, handle):
        self.library = library
        self.handle = handle
        self.encoding = library.get_encoding(handle).decode("ascii")
        self.codec = {"microsoft-cp1251": "cp1251"}.get(self.encoding.lower(), self.encoding)

    def spell(self, word):
        return bool(self.library.spell(self.handle, word.encode(self.codec)))

    def strings(self, operation, word):
        values = self.library.text_array()
        count = operation(self.handle, ctypes.byref(values), word.encode(self.codec))
        try:
            return [values[i].decode(self.codec) for i in range(count)]
        finally:
            self.library.free_list(self.handle, ctypes.byref(values), count)

    def stems(self, word):
        return self.strings(self.library.stem, word)

    def sample(self, category, word):
        try:
            spelled = self.spell(word)
        except UnicodeEncodeError:
            return {"kind": "unencodable", "word": word}
        analyses = self.strings(self.library.analyze, word)
        return {
            "kind": category,
            "word": word,
            "spelled": spelled,
            "stems": self.stems(word),
            "analysisSha256": hashlib.sha256(json_line(analyses).encode()).hexdigest(),
        }


def lexical(word):
    return bool(word) and all(unicodedata.category(letter)[0] in "LM" for letter in word)


def normalized(word):
    return unicodedata.normalize("NFC", word).casefold()


def load_affix_rules(aff, codec):
    kind = "short"
    aliases = []
    prefixes = defaultdict(list)
    has_suffixes = False
    for line in aff.read_bytes().decode(codec, errors="surrogateescape").lstrip("\ufeff").splitlines():
        columns = line.split()
        if len(columns) < 2:
            continue
        directive, value = columns[:2]
        if directive == "FLAG":
            kind = value
        if directive == "AF":
            aliases.append(value)
        if directive == "PFX" and len(columns) >= 5:
            strip, prefix = columns[2], columns[3].split("/", 1)[0]
            prefixes[value].append(("" if strip == "0" else strip, "" if prefix == "0" else prefix))
        if directive == "SFX" and len(columns) >= 5:
            has_suffixes = True
    # The first AF directive is the count, so an alias ID is its list index.
    return kind, aliases, prefixes, has_suffixes


def flags_for(text, kind, aliases):
    if aliases:
        if not text.isdigit() or int(text) >= len(aliases):
            return []
        text = aliases[int(text)]
    if kind == "num":
        return text.split(",")
    if kind == "long":
        return [text[i : i + 2] for i in range(0, len(text), 2)]
    return list(text)


def dictionary_entries(dic, codec):
    with dic.open("rb") as source:
        next(source)
        for index, line in enumerate(source):
            if index >= SCAN_LIMIT:
                return
            parts = line.split(maxsplit=1)
            if not parts:
                continue
            word, _, flags = parts[0].partition(b"/")
            try:
                text = word.decode(codec)
                flag_text = flags.decode(codec)
            except UnicodeDecodeError:
                continue
            if lexical(text):
                yield text, flag_text


def prefix_forms(word, flags, prefixes):
    for flag in flags:
        for strip, add in prefixes.get(flag, []):
            if word.startswith(strip):
                yield add + word[len(strip) :]


def derived_forms(oracle, word, flags, prefixes, has_suffixes):
    if has_suffixes:
        yield from oracle.strings(oracle.library.suffix_suggest, word)
    yield from prefix_forms(word, flags, prefixes)


def select_words(oracle, aff, dic):
    kind, aliases, prefixes, has_suffixes = load_affix_rules(aff, oracle.codec)
    known = []
    derived = []
    direct = []
    non_ascii = None
    for word, flags in dictionary_entries(dic, oracle.codec):
        if not oracle.spell(word):
            continue
        if len(known) < KNOWN_COUNT and word not in known:
            known.append(word)
        if non_ascii is None and not word.isascii():
            non_ascii = word
        normalized_word = normalized(word)
        if len(derived) < DERIVED_COUNT:
            flag_values = flags_for(flags, kind, aliases)
            for form in dict.fromkeys(derived_forms(oracle, word, flag_values, prefixes, has_suffixes)):
                if normalized(form) == normalized_word or form in derived or not lexical(form):
                    continue
                if oracle.spell(form) and normalized_word in map(normalized, oracle.stems(form)):
                    derived.append(form)
                    if len(derived) == DERIVED_COUNT:
                        break
        if len(direct) < DERIVED_COUNT and word not in direct:
            if any(normalized(stem) != normalized_word for stem in oracle.stems(word)):
                direct.append(word)
        has_enough_derived = len(derived) == DERIVED_COUNT or (
            not prefixes and not has_suffixes and len(direct) == DERIVED_COUNT
        )
        if len(known) == KNOWN_COUNT and non_ascii is not None and has_enough_derived:
            break
    if len(known) != KNOWN_COUNT:
        raise ValueError(f"{aff.name}: found only {len(known)} known entries")
    if non_ascii and non_ascii not in known:
        known[-1] = non_ascii
    derived = list(dict.fromkeys([*derived, *direct]))[:DERIVED_COUNT]
    if not derived:
        reason = (
            "no PFX/SFX rules or sampled entry with a different stem"
            if not prefixes and not has_suffixes
            else f"no oracle-confirmed different stem among the first {SCAN_LIMIT} entries"
        )
    else:
        reason = None
    unknown = []
    for index, word in enumerate(known):
        ending = f"qzxq{chr(97 + index)}qzx"
        candidates = [f"{word}{ending}", f"{non_ascii or word}{ending}"]
        if oracle.encoding.upper() == "UTF-8":
            candidates.append(f"{word}{ending}🧪")
        rejected = next((candidate for candidate in candidates if not oracle.spell(candidate)), None)
        if rejected is None:
            raise ValueError(f"{aff.name}: no rejected candidate for {word!r}")
        unknown.append(rejected)
    return [("known", word) for word in known] + [("unknown", word) for word in unknown] + [
        ("derived", word) for word in derived
    ], reason


def file_fixture(oracle, aff, dic, samples):
    return {
        "encoding": oracle.encoding,
        "affSha256": file_sha256(aff),
        "dicSha256": file_sha256(dic),
        "samples": [oracle.sample(kind, word) for kind, word in samples],
    }


def public_rows(library, root):
    pairs = sorted(aff for aff in root.rglob("*.aff") if aff.with_suffix(".dic").is_file())
    if len(pairs) != PAIR_COUNT:
        raise ValueError(f"Expected {PAIR_COUNT} .aff/.dic pairs in {root}, found {len(pairs)}")
    for aff in pairs:
        dic = aff.with_suffix(".dic")
        with library.open(aff, dic) as oracle:
            samples, missing_derived = select_words(oracle, aff, dic)
            relative = aff.relative_to(root).as_posix()
            yield {
                "aff": relative,
                **file_fixture(oracle, aff, dic, samples),
                "missingDerived": missing_derived,
            }


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    parser.add_argument("--libreoffice", type=Path, required=True, help="directory of the pinned archive")
    parser.add_argument("--library", help="path to the upstream Hunspell 1.7.6 shared library")
    args = parser.parse_args()
    path = args.library or ctypes.util.find_library("hunspell-1.7") or ctypes.util.find_library("hunspell")
    if not path:
        parser.error("Hunspell shared library unavailable. Pass --library with the full path.")
    library = HunspellLibrary(path)
    print(json_line({"libreOfficeCommit": REVISION, "hunspell": VERSION, "pairCount": PAIR_COUNT}))
    for row in public_rows(library, args.libreoffice):
        print(json_line(row))


if __name__ == "__main__":
    sys.stdout.reconfigure(encoding="utf-8", newline="\n")
    main()
