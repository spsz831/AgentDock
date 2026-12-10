import { configDefaults, defineConfig } from 'vitest/config';

export default defineConfig({
  test: {
    // 每个测试文件使用独立临时目录，结束后自动清理（见 test/setup.ts）。
    setupFiles: ['./test/setup.ts'],
    // 迁移演练产物不是项目测试，默认跳过。
    exclude: [...configDefaults.exclude, 'agentdock-package/**'],
  },
});
