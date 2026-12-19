{
  'variables': {
    'hunspell_source': 'hunspell-1.7.6/src/hunspell',
    'macosx_deployment_target': '<!(node -p "process.env.MACOSX_DEPLOYMENT_TARGET || \'13.0\'")',
  },
  'targets': [
    {
      'target_name': 'hunspell',
      'include_dirs': [
        '<(hunspell_source)',
        '<!(node -p "require(\'node-addon-api\').include_dir")',
      ],
      'defines': ['HUNSPELL_STATIC', 'NAPI_VERSION=8'],
      'sources': [
        'addon.cc',
        '<(hunspell_source)/affentry.cxx',
        '<(hunspell_source)/affixmgr.cxx',
        '<(hunspell_source)/csutil.cxx',
        '<(hunspell_source)/filemgr.cxx',
        '<(hunspell_source)/hashmgr.cxx',
        '<(hunspell_source)/hunspell.cxx',
        '<(hunspell_source)/hunspelltrace.cxx',
        '<(hunspell_source)/hunzip.cxx',
        '<(hunspell_source)/phonet.cxx',
        '<(hunspell_source)/replist.cxx',
        '<(hunspell_source)/suggestmgr.cxx',
      ],
      'cflags_cc!': ['-fno-exceptions'],
      'xcode_settings': {
        'GCC_ENABLE_CPP_EXCEPTIONS': 'YES',
        'MACOSX_DEPLOYMENT_TARGET': '<(macosx_deployment_target)',
      },
      'msvs_settings': {
        'VCCLCompilerTool': {
          'ExceptionHandling': 1,
          'AdditionalOptions': ['/utf-8'],
        },
      },
    },
  ],
}
