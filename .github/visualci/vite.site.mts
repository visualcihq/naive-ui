// The docs site as production builds it (debug demos left out), but with
// naive-ui resolved to src/ so it needs no package build first.
import path from 'node:path'
import config from '../../vite.config.mts'

const root = path.resolve(__dirname, '../..')
export default {
  ...config,
  resolve: {
    alias: [
      { find: 'naive-ui/generic', replacement: path.join(root, 'generic') },
      { find: 'naive-ui', replacement: path.join(root, 'src') }
    ]
  }
}
