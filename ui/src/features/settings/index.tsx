import { Outlet } from '@tanstack/react-router'
import { Header } from '@/components/layout/header'
import { Main } from '@/components/layout/main'

// The sidebar and phone tabs identify Settings. Centre each page in the available space.
export function Settings() {
  return (
    <>
      <Header title='Settings' />
      <Main>
        <div className='mx-auto flex w-full max-w-3xl'>
          <Outlet />
        </div>
      </Main>
    </>
  )
}
