import test from 'node:test';
import assert from 'node:assert/strict';
import {
  buildMediaHandleKeys,
  checkOrRequestMediaReadPermission,
  formatProjectSavedNotice,
  normalizeProjectPathKey,
} from './mediaHandleStore.ts';

test('buildMediaHandleKeys prefers exact fileName::fileSize with filename fallback', () => {
  assert.deepEqual(buildMediaHandleKeys({ fileName: '近现代史.mp3', fileSize: 123456.4 }), [
    '近现代史.mp3::123456',
    '近现代史.mp3',
  ]);
  assert.deepEqual(buildMediaHandleKeys({ fileName: 'Demo.MP4', fileSize: 0 }), ['demo.mp4']);
  assert.deepEqual(buildMediaHandleKeys({ fileName: '   ' }), []);
});

test('checkOrRequestMediaReadPermission distinguishes silent check vs interactive request', async () => {
  const noopWritable = async () => ({ write: async () => {}, close: async () => {} });
  let reqCount = 0;
  const promptHandle = {
    createWritable: noopWritable,
    queryPermission: async () => 'prompt' as PermissionState,
    requestPermission: async () => {
      reqCount += 1;
      return 'granted' as PermissionState;
    },
  };

  assert.equal(await checkOrRequestMediaReadPermission(promptHandle, false), 'prompt');
  assert.equal(reqCount, 0);
  assert.equal(await checkOrRequestMediaReadPermission(promptHandle, true), 'granted');
  assert.equal(reqCount, 1);

  const grantedHandle = {
    createWritable: noopWritable,
    queryPermission: async () => 'granted' as PermissionState,
  };
  assert.equal(await checkOrRequestMediaReadPermission(grantedHandle, false), 'granted');
});

test('normalizeProjectPathKey strips .vbproj case-insensitively and trims whitespace', () => {
  assert.equal(normalizeProjectPathKey('  论持久战.VBPROJ  '), '论持久战');
  assert.equal(normalizeProjectPathKey('抗日战争'), '抗日战争');
});

test('formatProjectSavedNotice shows exact recorded path or honest browser-limit note', () => {
  assert.equal(
    formatProjectSavedNotice({
      fileName: '论持久战.vbproj',
      recordedPath: 'D:\\历史工程\\论持久战.vbproj',
      overwrittenInPlace: true,
    }),
    '已保存工程文件「D:\\历史工程\\论持久战.vbproj」',
  );
  assert.match(
    formatProjectSavedNotice({
      fileName: '论持久战.vbproj',
      overwrittenInPlace: true,
    }),
    /已直接覆写原文件.*浏览器隐藏上层目录/,
  );
  assert.match(
    formatProjectSavedNotice({
      fileName: '副本.vbproj',
      saveAs: true,
    }),
    /^已另存工程文件「副本\.vbproj」/,
  );
  assert.match(
    formatProjectSavedNotice({
      fileName: '论持久战.vbproj',
      viaFallbackDownload: true,
    }),
    /下载记录/,
  );
});
