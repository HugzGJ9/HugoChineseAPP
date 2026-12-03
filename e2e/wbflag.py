"""The workbook switch. Public mode (no switch) shows only the HSK lists; his Excel workbook, Grammar and Sync appear once
localStorage `hz.wb` is 'true' (the 7-tap gesture on About sets it). Scripts that import the sample workbook call
`workbook_on(ctx)` right after `new_context`. The script sets the key only while it is unset, so a later switch-off sticks."""
WB_ON = "try{if(localStorage.getItem('hz.wb')===null)localStorage.setItem('hz.wb','true')}catch(e){}"


async def workbook_on(ctx):
    await ctx.add_init_script(WB_ON)
    return ctx
