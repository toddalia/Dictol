#include <cstring>
#include <memory>
#include <string>

#include <napi.h>

#include "hunspell.h"

namespace {

std::string readWord(const Napi::CallbackInfo& info) {
  if (info.Length() != 1 || !info[0].IsBuffer()) {
    throw Napi::TypeError::New(info.Env(), "Hunspell expects an encoded word Buffer");
  }
  const auto word = info[0].As<Napi::Buffer<char>>();
  if (word.Length() == 0) return {};
  if (std::memchr(word.Data(), '\0', word.Length())) {
    throw Napi::TypeError::New(info.Env(), "Hunspell word cannot contain NUL bytes");
  }
  return std::string(word.Data(), word.Length());
}

class HunspellBinding : public Napi::ObjectWrap<HunspellBinding> {
 public:
  static Napi::Object init(Napi::Env env, Napi::Object exports) {
    exports.Set("Hunspell", DefineClass(env, "Hunspell", {
      InstanceAccessor("encoding", &HunspellBinding::encoding, nullptr),
      InstanceMethod("analyze", &HunspellBinding::analyze),
      InstanceMethod("stem", &HunspellBinding::stem),
      InstanceMethod("spell", &HunspellBinding::spell),
    }));
    return exports;
  }

  explicit HunspellBinding(const Napi::CallbackInfo& info)
      : ObjectWrap(info), handle_(nullptr, Hunspell_destroy) {
    const auto affPath = info[0].As<Napi::String>().Utf8Value();
    const auto dicPath = info[1].As<Napi::String>().Utf8Value();
    handle_.reset(Hunspell_create(affPath.c_str(), dicPath.c_str()));
  }

 private:
  using WordListFunction = int (*)(Hunhandle*, char***, const char*);

  Napi::Value encoding(const Napi::CallbackInfo& info) {
    return Napi::String::New(info.Env(), Hunspell_get_dic_encoding(handle_.get()));
  }

  Napi::Value analyze(const Napi::CallbackInfo& info) {
    return wordList(info, Hunspell_analyze);
  }

  Napi::Value stem(const Napi::CallbackInfo& info) {
    return wordList(info, Hunspell_stem);
  }

  Napi::Value spell(const Napi::CallbackInfo& info) {
    const auto word = readWord(info);
    return Napi::Boolean::New(info.Env(), Hunspell_spell(handle_.get(), word.c_str()) != 0);
  }

  Napi::Array wordList(const Napi::CallbackInfo& info, WordListFunction search) {
    const auto word = readWord(info);
    char** entries = nullptr;
    const int count = search(handle_.get(), &entries, word.c_str());
    const auto freeList = [this, count](char** list) {
      Hunspell_free_list(handle_.get(), &list, count);
    };
    const std::unique_ptr<char*, decltype(freeList)> list(entries, freeList);

    auto result = Napi::Array::New(info.Env(), count);
    for (int index = 0; index < count; ++index) {
      const char* entry = list.get()[index];
      result.Set(index, Napi::Buffer<char>::Copy(info.Env(), entry, std::strlen(entry)));
    }
    return result;
  }

  std::unique_ptr<Hunhandle, decltype(&Hunspell_destroy)> handle_;
};

Napi::Object init(Napi::Env env, Napi::Object exports) {
  return HunspellBinding::init(env, exports);
}

}  // namespace

NODE_API_MODULE(hunspell, init)
