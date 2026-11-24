// SPDX-License-Identifier: AGPL-3.0-or-later
// Stand-in for libgit2 (git/*, local_history.cpp, text_eval_vcs.cpp, project_git_hash.cpp) in the
// wasm build.
//
// The browser core does no version control, but KiCad's common libraries reference libgit2, and
// the project/text-variable code calls into it opportunistically (e.g. ${VCSHASH}). This archive
// (built into build/wasm/sysroot/lib/libgit2.a by scripts/wasm/deps.sh) lets KiCad's
// find_package() succeed unchanged and gives the linker every function the core references. Each
// one fails the way libgit2 does when there is no repository: lookups return GIT_ENOTFOUND,
// constructors return GIT_ERROR, frees do nothing. The list came from the core-harness link
// (docs/build/m0-recipe.md §3.1, R10); add to it when the link reports more.

#include <git2.h>
#include <string.h>

static const git_error s_error = { (char*) "libgit2 is not available in the KiCad web core",
                                   GIT_ERROR_NONE };

const git_error* git_error_last( void ) { return &s_error; }

// --- repository ------------------------------------------------------------------------------
int git_repository_open( git_repository** out, const char* path )
{
    (void) path; *out = NULL; return GIT_ENOTFOUND;
}
void        git_repository_free( git_repository* repo ) { (void) repo; }
const char* git_repository_path( const git_repository* repo ) { (void) repo; return NULL; }
const char* git_repository_workdir( const git_repository* repo ) { (void) repo; return NULL; }
int git_repository_head( git_reference** out, git_repository* repo )
{
    (void) repo; *out = NULL; return GIT_ENOTFOUND;
}
int git_repository_config( git_config** out, git_repository* repo )
{
    (void) repo; *out = NULL; return GIT_ERROR;
}

// --- config ----------------------------------------------------------------------------------
int  git_config_open_default( git_config** out ) { *out = NULL; return GIT_ENOTFOUND; }
void git_config_free( git_config* cfg ) { (void) cfg; }
int  git_config_get_entry( git_config_entry** out, const git_config* cfg, const char* name )
{
    (void) cfg; (void) name; *out = NULL; return GIT_ENOTFOUND;
}
void git_config_entry_free( git_config_entry* entry ) { (void) entry; }

// --- references and branches -----------------------------------------------------------------
void        git_reference_free( git_reference* ref ) { (void) ref; }
int         git_reference_is_branch( const git_reference* ref ) { (void) ref; return 0; }
const char* git_reference_name( const git_reference* ref ) { (void) ref; return ""; }
int git_reference_name_to_id( git_oid* out, git_repository* repo, const char* name )
{
    (void) repo; (void) name; memset( out, 0, sizeof( *out ) ); return GIT_ENOTFOUND;
}
int git_reference_resolve( git_reference** out, const git_reference* ref )
{
    (void) ref; *out = NULL; return GIT_ENOTFOUND;
}
int git_branch_name( const char** out, const git_reference* ref )
{
    (void) ref; *out = NULL; return GIT_ENOTFOUND;
}
int git_branch_upstream_remote( git_buf* buf, git_repository* repo, const char* refname )
{
    (void) buf; (void) repo; (void) refname; return GIT_ENOTFOUND;
}
void git_buf_dispose( git_buf* buffer ) { (void) buffer; }
void git_strarray_dispose( git_strarray* array )
{
    if( array )
    {
        array->strings = NULL;
        array->count = 0;
    }
}

// --- remotes ---------------------------------------------------------------------------------
int git_remote_list( git_strarray* out, git_repository* repo )
{
    (void) repo; out->strings = NULL; out->count = 0; return 0;
}
int git_remote_lookup( git_remote** out, git_repository* repo, const char* name )
{
    (void) repo; (void) name; *out = NULL; return GIT_ENOTFOUND;
}
void        git_remote_free( git_remote* remote ) { (void) remote; }
const char* git_remote_name( const git_remote* remote ) { (void) remote; return ""; }
const char* git_remote_url( const git_remote* remote ) { (void) remote; return ""; }

// --- objects, commits, trees -----------------------------------------------------------------
int git_revparse_single( git_object** out, git_repository* repo, const char* spec )
{
    (void) repo; (void) spec; *out = NULL; return GIT_ENOTFOUND;
}
void           git_object_free( git_object* object ) { (void) object; }
const git_oid* git_object_id( const git_object* obj ) { (void) obj; return NULL; }
git_object_t   git_object_type( const git_object* obj ) { (void) obj; return GIT_OBJECT_INVALID; }
int git_tag_peel( git_object** tag_target_out, const git_tag* tag )
{
    (void) tag; *tag_target_out = NULL; return GIT_ENOTFOUND;
}
int git_tag_list_match( git_strarray* tag_names, const char* pattern, git_repository* repo )
{
    (void) pattern; (void) repo; tag_names->strings = NULL; tag_names->count = 0; return 0;
}
int git_commit_lookup( git_commit** commit, git_repository* repo, const git_oid* id )
{
    (void) repo; (void) id; *commit = NULL; return GIT_ENOTFOUND;
}
void                 git_commit_free( git_commit* commit ) { (void) commit; }
git_time_t           git_commit_time( const git_commit* commit ) { (void) commit; return 0; }
const git_signature* git_commit_author( const git_commit* commit ) { (void) commit; return NULL; }
const git_signature* git_commit_committer( const git_commit* commit ) { (void) commit; return NULL; }
int git_commit_tree( git_tree** tree_out, const git_commit* commit )
{
    (void) commit; *tree_out = NULL; return GIT_ENOTFOUND;
}
void git_tree_free( git_tree* tree ) { (void) tree; }
int  git_tree_entry_bypath( git_tree_entry** out, const git_tree* root, const char* path )
{
    (void) root; (void) path; *out = NULL; return GIT_ENOTFOUND;
}
void           git_tree_entry_free( git_tree_entry* entry ) { (void) entry; }
const git_oid* git_tree_entry_id( const git_tree_entry* entry ) { (void) entry; return NULL; }

// --- revwalk ---------------------------------------------------------------------------------
int git_revwalk_new( git_revwalk** out, git_repository* repo )
{
    (void) repo; *out = NULL; return GIT_ERROR;
}
void git_revwalk_free( git_revwalk* walk ) { (void) walk; }
int  git_revwalk_sorting( git_revwalk* walk, unsigned int sort_mode )
{
    (void) walk; (void) sort_mode; return GIT_ERROR;
}
int git_revwalk_push( git_revwalk* walk, const git_oid* id )
{
    (void) walk; (void) id; return GIT_ERROR;
}
int git_revwalk_next( git_oid* out, git_revwalk* walk )
{
    (void) out; (void) walk; return GIT_ITEROVER;
}

// --- status ----------------------------------------------------------------------------------
int git_status_options_init( git_status_options* opts, unsigned int version )
{
    memset( opts, 0, sizeof( *opts ) );
    opts->version = version;
    return 0;
}
int git_status_list_new( git_status_list** out, git_repository* repo,
                         const git_status_options* opts )
{
    (void) repo; (void) opts; *out = NULL; return GIT_ERROR;
}
size_t git_status_list_entrycount( git_status_list* statuslist ) { (void) statuslist; return 0; }
void   git_status_list_free( git_status_list* statuslist ) { (void) statuslist; }

// --- object ids (pure functions, implemented for real) -----------------------------------------
int git_oid_cmp( const git_oid* a, const git_oid* b )
{
    return memcmp( a->id, b->id, sizeof( a->id ) );
}
int git_oid_cpy( git_oid* out, const git_oid* src )
{
    memcpy( out, src, sizeof( *out ) );
    return 0;
}
int git_oid_is_zero( const git_oid* id )
{
    for( size_t i = 0; i < sizeof( id->id ); ++i )
    {
        if( id->id[i] )
            return 0;
    }

    return 1;
}

static int hexval( char c )
{
    if( c >= '0' && c <= '9' )
        return c - '0';
    if( c >= 'a' && c <= 'f' )
        return c - 'a' + 10;
    if( c >= 'A' && c <= 'F' )
        return c - 'A' + 10;
    return -1;
}

int git_oid_fromstrn( git_oid* out, const char* str, size_t length )
{
    memset( out, 0, sizeof( *out ) );

    if( length > 2 * sizeof( out->id ) )
        return GIT_ERROR;

    for( size_t i = 0; i < length; ++i )
    {
        int v = hexval( str[i] );

        if( v < 0 )
            return GIT_ERROR;

        out->id[i / 2] |= (unsigned char) ( i % 2 ? v : v << 4 );
    }

    return 0;
}

int git_oid_fromstr( git_oid* out, const char* str )
{
    return git_oid_fromstrn( out, str, 2 * sizeof( out->id ) );
}

char* git_oid_tostr( char* out, size_t n, const git_oid* id )
{
    static const char hex[] = "0123456789abcdef";
    size_t            i = 0;

    if( !out || n == 0 )
        return out;

    for( ; i + 1 < n && i < 2 * sizeof( id->id ); ++i )
        out[i] = hex[( id->id[i / 2] >> ( i % 2 ? 0 : 4 ) ) & 0xf];

    out[i] = '\0';
    return out;
}
