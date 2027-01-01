import tseslint from 'typescript-eslint';

// 阶段 0 最小 ESLint 配置：忽略构建产物与依赖目录
export default tseslint.config(
  { ignores: ['**/dist/**', '**/coverage/**', '**/node_modules/**'] },
  ...tseslint.configs.recommended,
);
