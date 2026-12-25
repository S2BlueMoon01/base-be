export default {
  extends: ['@commitlint/config-conventional'],
  rules: {
    'header-max-length': [2, 'always', 100],
    'scope-empty': [0],
    'scope-case': [0],
    'subject-case': [0],
  },
};
