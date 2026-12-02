const path = require('path');
const CopyWebpackPlugin = require('copy-webpack-plugin');
const pluginJson = require('./src/plugin.json');
const packageJson = require('./package.json');

// Grafana loads panel plugins as AMD modules and supplies these libraries itself,
// so they must NOT be bundled (otherwise the panel would run a second copy of React).
const externals = [
  'react',
  'react-dom',
  'react/jsx-runtime',
  'rxjs',
  'lodash',
  '@emotion/css',
  '@emotion/react',
  /^@grafana\/ui/i,
  /^@grafana\/runtime/i,
  /^@grafana\/data/i,
];

module.exports = (_env, argv) => ({
  entry: './src/module.ts',
  devtool: argv.mode === 'production' ? 'source-map' : 'eval-source-map',
  output: {
    path: path.resolve(__dirname, 'dist'),
    filename: 'module.js',
    library: { type: 'amd' },
    publicPath: `public/plugins/${pluginJson.id}/`,
    uniqueName: pluginJson.id,
    clean: true,
  },
  externals,
  resolve: {
    extensions: ['.ts', '.tsx', '.js', '.mjs'],
    // TypeScript rewrites './logic.ts' imports to './logic.js'; point those back at the .ts source.
    extensionAlias: { '.js': ['.ts', '.tsx', '.js'] },
  },
  module: {
    rules: [{ test: /\.tsx?$/, loader: 'ts-loader', options: { transpileOnly: true }, exclude: /node_modules/ }],
  },
  plugins: [
    new CopyWebpackPlugin({
      patterns: [
        {
          from: 'src/plugin.json',
          to: '.',
          // Version comes from package.json, so there's one place to bump it.
          transform: (content) =>
            content
              .toString()
              .replace(/%VERSION%/g, packageJson.version)
              .replace(/%TODAY%/g, new Date().toISOString().slice(0, 10)),
        },
        { from: 'src/img', to: 'img' },
        { from: 'README.md', to: '.' },
        { from: 'CHANGELOG.md', to: '.' },
        { from: 'LICENSE', to: '.' },
      ],
    }),
  ],
  performance: { hints: false },
});
