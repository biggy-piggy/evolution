import { createRoot } from 'react-dom/client'
import App from './App'

const root = document.getElementById('root')
if (!root) throw new Error('Не найден корневой элемент Evolution')

createRoot(root).render(<App />)
