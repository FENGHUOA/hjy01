import './styles/base.css'
import './styles/pages.css'
import './styles/article.css'
import './styles/responsive.css'
import { watchTheme } from './components/ui'
import { sync } from './services/repository'
import { run } from './router'

watchTheme()
await sync()
run()
